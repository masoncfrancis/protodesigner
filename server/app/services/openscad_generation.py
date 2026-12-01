import base64
import logging
import re

from google import genai

from app.config import GEMINI_API_KEY, GEMINI_CODE_MODEL
from app.models import PrintPlan, PrototypeBrief
from app.services.image_generation import GeminiConfigurationError, GeminiUpstreamError

logger = logging.getLogger(__name__)

OPENSCAD_PROMPT = """Generate editable OpenSCAD source for an approximate, printable enclosure
based primarily on the supplied concept image and secondarily on the approved physical brief.
Preserve the visible silhouette, proportions, controls, ports, and surface details as closely
as practical. Use millimeters and expose important dimensions as top-level parameters. Prefer
native OpenSCAD primitives and clear modules; include no external libraries, imported assets,
or explanatory prose. Output only valid .scad source code, without Markdown fences. This is a
concept model, not a certified manufacturing design.

Approved physical brief:
"""

PRINT_PLAN_PROMPT = """Plan how to 3D-print the approved product enclosure. Use the supplied concept
image as visual context and the approved physical brief as the source of truth. Choose one piece
when it is reasonably printable as one part; otherwise split it into a practical set of at most
six printable parts. Favor simple, robust assembly and avoid unnecessary hardware or tiny pieces.
Describe each part, its print orientation, joining method, and assembly notes. Give each part a
unique lowercase snake_case id starting with a letter. Set position_mm and rotation_deg to place
the part in the assembled model using a shared coordinate system (millimeters and degrees).
Return only JSON matching this schema:
{"strategy":"single_piece","rationale":"...","assembly_overview":"...",
"parts":[{"id":"base","name":"...","description":"...","print_orientation":"...",
"joining_method":"...","assembly_notes":"...","position_mm":[0,0,0],
"rotation_deg":[0,0,0]}]}
For a multi-part model use the strategy value "multi_part". Keep the part geometry in local
coordinates around its own origin; the assembly positions are applied by the assembly script.

Approved physical brief:
"""

PART_OPENSCAD_PROMPT = """Generate editable OpenSCAD source for the requested printable part in a
coordinated set. Use millimeters and native OpenSCAD primitives only; do not use external
libraries or imported assets. Define exactly this top-level module and put the part geometry
inside it: module {module_name}() {{ ... }}. The assembly script will call this module. Do not
add a top-level preview or call to the module. Keep mating geometry dimensionally consistent with
the other parts and their stated joining method. Use parameters and clear submodules where useful.
Output only valid OpenSCAD source, without Markdown fences or prose. This is a concept model, not
a validated manufacturing design.

Approved physical brief:
{brief}

Approved print plan:
{plan}

Part to generate:
{part}
"""


def _strip_code_fence(text: str) -> str:
    lines = text.strip().splitlines()
    if lines and lines[0].strip().startswith("```"):
        lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines.pop()
    return "\n".join(lines).strip()


async def generate_openscad(
    image_data: bytes,
    mime_type: str,
    brief: PrototypeBrief,
) -> str:
    if not GEMINI_API_KEY or GEMINI_API_KEY == "replace-me":
        raise GeminiConfigurationError("Gemini credentials are not configured")

    client = genai.Client(
        api_key=GEMINI_API_KEY,
        http_options={"api_version": "v1beta"},
    )
    try:
        interaction = await client.aio.interactions.create(
            model=GEMINI_CODE_MODEL,
            input=[
                {
                    "type": "text",
                    "text": f"{OPENSCAD_PROMPT}{brief.model_dump_json(indent=2)}",
                },
                {
                    "type": "image",
                    "data": base64.b64encode(image_data).decode("ascii"),
                    "mime_type": mime_type,
                },
            ],
        )
    except Exception as error:
        logger.error("Gemini OpenSCAD request failed: %s: %s", type(error).__name__, error)
        raise GeminiUpstreamError("OpenSCAD generation failed") from error
    finally:
        await client.aio.aclose()

    code = _strip_code_fence(interaction.output_text or "")
    if not code:
        raise GeminiUpstreamError("Gemini returned no OpenSCAD code")
    return code

async def create_print_plan(
    image_data: bytes,
    mime_type: str,
    brief: PrototypeBrief,
) -> PrintPlan:
    if not GEMINI_API_KEY or GEMINI_API_KEY == "replace-me":
        raise GeminiConfigurationError("Gemini credentials are not configured")

    client = genai.Client(
        api_key=GEMINI_API_KEY,
        http_options={"api_version": "v1beta"},
    )
    try:
        interaction = await client.aio.interactions.create(
            model=GEMINI_CODE_MODEL,
            input=[
                {
                    "type": "text",
                    "text": f"{PRINT_PLAN_PROMPT}{brief.model_dump_json(indent=2)}",
                },
                {
                    "type": "image",
                    "data": base64.b64encode(image_data).decode("ascii"),
                    "mime_type": mime_type,
                },
            ],
        )
    except Exception as error:
        logger.error("Gemini print-plan request failed: %s: %s", type(error).__name__, error)
        raise GeminiUpstreamError("Print plan generation failed") from error
    finally:
        await client.aio.aclose()

    output = _strip_code_fence(interaction.output_text or "")
    try:
        return PrintPlan.model_validate_json(output)
    except ValueError as error:
        logger.error("Gemini returned an invalid print plan")
        raise GeminiUpstreamError("Gemini returned an invalid print plan") from error


def part_module_name(part_id: str) -> str:
    safe_id = re.sub(r"[^a-zA-Z0-9_]", "_", part_id)
    if not safe_id or not safe_id[0].isalpha():
        safe_id = f"part_{safe_id}"
    return f"part_{safe_id}"


async def generate_print_part(
    image_data: bytes,
    mime_type: str,
    brief: PrototypeBrief,
    plan: PrintPlan,
    part_id: str,
) -> str:
    if not GEMINI_API_KEY or GEMINI_API_KEY == "replace-me":
        raise GeminiConfigurationError("Gemini credentials are not configured")
    part = next((candidate for candidate in plan.parts if candidate.id == part_id), None)
    if part is None:
        raise ValueError("Part is not present in the approved print plan")

    module_name = part_module_name(part.id)
    prompt = PART_OPENSCAD_PROMPT.format(
        module_name=module_name,
        brief=brief.model_dump_json(indent=2),
        plan=plan.model_dump_json(indent=2),
        part=part.model_dump_json(indent=2),
    )
    client = genai.Client(
        api_key=GEMINI_API_KEY,
        http_options={"api_version": "v1beta"},
    )
    try:
        interaction = await client.aio.interactions.create(
            model=GEMINI_CODE_MODEL,
            input=[
                {"type": "text", "text": prompt},
                {
                    "type": "image",
                    "data": base64.b64encode(image_data).decode("ascii"),
                    "mime_type": mime_type,
                },
            ],
        )
    except Exception as error:
        logger.error("Gemini part-generation request failed: %s: %s", type(error).__name__, error)
        raise GeminiUpstreamError("OpenSCAD part generation failed") from error
    finally:
        await client.aio.aclose()

    code = _strip_code_fence(interaction.output_text or "")
    if not code:
        raise GeminiUpstreamError("Gemini returned no OpenSCAD code for this part")
    if not re.search(rf"\bmodule\s+{re.escape(module_name)}\s*\(", code):
        raise GeminiUpstreamError("Gemini returned code without the required part module")
    return code
