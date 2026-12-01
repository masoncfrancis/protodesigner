from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class ChatMessage(BaseModel):
    role: Literal["system", "assistant", "user"]
    content: str = Field(min_length=1)


class PrototypeSummary(BaseModel):
    overall_form: str
    size_and_placement: str
    interaction_and_controls: str
    materials_and_finish: str
    build_constraints: str


class ChatRequest(BaseModel):
    messages: list[ChatMessage] = Field(min_length=1, max_length=100)
    stage: str = Field(min_length=1, max_length=100)
    summary: PrototypeSummary


class ChatResponse(BaseModel):
    message: ChatMessage


class BriefRequest(BaseModel):
    messages: list[ChatMessage] = Field(min_length=1, max_length=100)
    stage: str = Field(min_length=1, max_length=100)
    summary: PrototypeSummary


class PrototypeBrief(BaseModel):
    model_config = ConfigDict(extra="forbid")

    product_purpose: str
    overall_form_and_silhouette: str
    size_and_proportions: str
    orientation_and_placement: str
    handling_and_ergonomics: str
    internal_fit_constraints: str
    controls_and_indicators: str
    ports_and_connectors: str
    materials_and_finish: str
    color_palette: str
    seams_and_construction: str
    manufacturing_and_durability: str
    visual_direction: str


class BriefResponse(BaseModel):
    brief: PrototypeBrief


class OpenScadResponse(BaseModel):
    code: str


class PrintPart(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=r"^[a-z][a-z0-9_]{0,31}$")
    name: str = Field(min_length=1, max_length=80)
    description: str = Field(min_length=1, max_length=500)
    print_orientation: str = Field(min_length=1, max_length=300)
    joining_method: str = Field(min_length=1, max_length=300)
    assembly_notes: str = Field(min_length=1, max_length=500)
    position_mm: tuple[float, float, float]
    rotation_deg: tuple[float, float, float]


class PrintPlan(BaseModel):
    model_config = ConfigDict(extra="forbid")

    strategy: Literal["single_piece", "multi_part"]
    rationale: str = Field(min_length=1, max_length=1000)
    assembly_overview: str = Field(min_length=1, max_length=1000)
    parts: list[PrintPart] = Field(min_length=1, max_length=6)

    @model_validator(mode="after")
    def validate_parts(self) -> "PrintPlan":
        ids = [part.id for part in self.parts]
        if len(ids) != len(set(ids)):
            raise ValueError("Part IDs must be unique")
        if (self.strategy == "single_piece") != (len(self.parts) == 1):
            raise ValueError("Single-piece plans must have exactly one part")
        return self


class PrintPlanResponse(BaseModel):
    plan: PrintPlan


class PrintPartResponse(BaseModel):
    part_id: str
    code: str


class BundleRequest(BaseModel):
    plan: PrintPlan
    part_codes: dict[str, str] = Field(max_length=6)
    assembly_code: str = Field(min_length=1, max_length=500_000)

    @model_validator(mode="after")
    def validate_bundle(self) -> "BundleRequest":
        expected_ids = {part.id for part in self.plan.parts}
        if set(self.part_codes) != expected_ids:
            raise ValueError("Bundle must contain code for every planned part")
        if any(not code.strip() or len(code) > 500_000 for code in self.part_codes.values()):
            raise ValueError("Part code is empty or too large")
        return self
