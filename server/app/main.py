from io import BytesIO
from zipfile import ZIP_DEFLATED, ZipFile

from fastapi import FastAPI, File, Form, HTTPException, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import ValidationError

from app.models import (
    BriefRequest,
    BriefResponse,
    BundleRequest,
    ChatMessage,
    ChatRequest,
    ChatResponse,
    OpenScadResponse,
    PrintPartResponse,
    PrintPlan,
    PrintPlanResponse,
    PrototypeBrief,
)
from app.services.image_generation import (
    GeminiConfigurationError,
    GeminiUpstreamError,
    generate_concept_image,
)
from app.services.openscad_generation import (
    create_print_plan,
    generate_openscad,
    generate_print_part,
)
from app.services.llm import (
    LLMConfigurationError,
    LLMUpstreamError,
    complete_chat,
    draft_prototype_brief,
)

app = FastAPI(title="ProtoDesigner API")
MAX_OPENSCAD_IMAGE_BYTES = 10 * 1024 * 1024


def _image_signature_matches(image_data: bytes, mime_type: str) -> bool:
    if mime_type == "image/png":
        return image_data.startswith(b"\x89PNG\r\n\x1a\n")
    if mime_type == "image/jpeg":
        return image_data.startswith(b"\xff\xd8\xff")
    if mime_type == "image/webp":
        return image_data.startswith(b"RIFF") and image_data[8:12] == b"WEBP"
    return False


async def _read_concept_image(image: UploadFile) -> tuple[bytes, str]:
    mime_type = image.content_type or ""
    if mime_type not in {"image/png", "image/jpeg", "image/webp"}:
        raise HTTPException(status_code=415, detail="Use a PNG, JPEG, or WebP concept image")

    image_data = await image.read(MAX_OPENSCAD_IMAGE_BYTES + 1)
    await image.close()
    if len(image_data) > MAX_OPENSCAD_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Concept image exceeds 10 MB limit")
    if not image_data or not _image_signature_matches(image_data, mime_type):
        raise HTTPException(status_code=415, detail="Uploaded image does not match its file type")
    return image_data, mime_type


def _parse_brief(brief_json: str) -> PrototypeBrief:
    if len(brief_json) > 20_000:
        raise HTTPException(status_code=413, detail="Prototype brief is too large")
    try:
        return PrototypeBrief.model_validate_json(brief_json)
    except ValidationError as error:
        raise HTTPException(status_code=422, detail="Invalid prototype brief") from error

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/api/chat", response_model=ChatResponse)
async def chat(request: ChatRequest) -> ChatResponse:
    try:
        content = await complete_chat(request)
    except LLMConfigurationError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    except LLMUpstreamError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error

    return ChatResponse(message=ChatMessage(role="assistant", content=content))


@app.post("/api/brief", response_model=BriefResponse)
async def create_brief(request: BriefRequest) -> BriefResponse:
    try:
        brief = await draft_prototype_brief(request)
    except LLMConfigurationError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    except LLMUpstreamError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error
    return BriefResponse(brief=brief)


@app.post("/api/images/generate")
async def create_concept_image(brief: PrototypeBrief) -> Response:
    try:
        image_data, mime_type = await generate_concept_image(brief)
    except GeminiConfigurationError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    except GeminiUpstreamError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error
    return Response(
        content=image_data,
        media_type=mime_type,
        headers={"Cache-Control": "no-store"},
    )


@app.post("/api/openscad/generate", response_model=OpenScadResponse)
async def create_openscad(
    image: UploadFile = File(...),
    brief_json: str = Form(...),
) -> OpenScadResponse:
    brief = _parse_brief(brief_json)
    image_data, mime_type = await _read_concept_image(image)

    try:
        code = await generate_openscad(image_data, mime_type, brief)
    except GeminiConfigurationError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    except GeminiUpstreamError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error
    return OpenScadResponse(code=code)


@app.post("/api/openscad/plan", response_model=PrintPlanResponse)
async def create_openscad_print_plan(
    image: UploadFile = File(...),
    brief_json: str = Form(...),
) -> PrintPlanResponse:
    brief = _parse_brief(brief_json)
    image_data, mime_type = await _read_concept_image(image)
    try:
        plan = await create_print_plan(image_data, mime_type, brief)
    except GeminiConfigurationError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    except GeminiUpstreamError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error
    return PrintPlanResponse(plan=plan)


@app.post("/api/openscad/parts/{part_id}/generate", response_model=PrintPartResponse)
async def create_openscad_part(
    part_id: str,
    image: UploadFile = File(...),
    brief_json: str = Form(...),
    plan_json: str = Form(...),
) -> PrintPartResponse:
    brief = _parse_brief(brief_json)
    if len(plan_json) > 50_000:
        raise HTTPException(status_code=413, detail="Print plan is too large")
    try:
        plan = PrintPlan.model_validate_json(plan_json)
    except ValidationError as error:
        raise HTTPException(status_code=422, detail="Invalid print plan") from error
    image_data, mime_type = await _read_concept_image(image)
    try:
        code = await generate_print_part(image_data, mime_type, brief, plan, part_id)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except GeminiConfigurationError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    except GeminiUpstreamError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error
    return PrintPartResponse(part_id=part_id, code=code)


@app.post("/api/openscad/bundle")
async def download_openscad_bundle(request: BundleRequest) -> Response:
    archive = BytesIO()
    with ZipFile(archive, "w", compression=ZIP_DEFLATED) as bundle:
        for part in request.plan.parts:
            bundle.writestr(f"{part.id}.scad", request.part_codes[part.id])
        bundle.writestr("assembly.scad", request.assembly_code)
        bundle.writestr("PRINT-PLAN.txt", request.plan.model_dump_json(indent=2))
    return Response(
        content=archive.getvalue(),
        media_type="application/zip",
        headers={
            "Cache-Control": "no-store",
            "Content-Disposition": 'attachment; filename="protodesigner-model.zip"',
        },
    )
