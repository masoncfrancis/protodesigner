export type ChatRole = 'assistant' | 'user'
export type PrototypeBrief = {
  product_purpose: string
  overall_form_and_silhouette: string
  size_and_proportions: string
  orientation_and_placement: string
  handling_and_ergonomics: string
  internal_fit_constraints: string
  controls_and_indicators: string
  ports_and_connectors: string
  materials_and_finish: string
  color_palette: string
  seams_and_construction: string
  manufacturing_and_durability: string
  visual_direction: string
}

export type PrintPart = {
  id: string
  name: string
  description: string
  print_orientation: string
  joining_method: string
  assembly_notes: string
  position_mm: [number, number, number]
  rotation_deg: [number, number, number]
}

export type PrintPlan = {
  strategy: 'single_piece' | 'multi_part'
  rationale: string
  assembly_overview: string
  parts: PrintPart[]
}

export type DiscoveryRequest = {
  messages: { role: ChatRole; content: string }[]
  stage: string
  summary: {
    overall_form: string
    size_and_placement: string
    interaction_and_controls: string
    materials_and_finish: string
    build_constraints: string
  }
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

  if (!response.ok) {
    const body = await response.json().catch(() => null) as { detail?: string } | null
    throw new Error(body?.detail ?? `Request failed (${response.status})`)
  }

  return response.json() as Promise<T>
}

export async function sendChat(request: DiscoveryRequest): Promise<string> {
  const body = await postJson<{ message?: { content?: string } }>('/api/chat', request)
  if (!body.message?.content) throw new Error('LLM returned an empty response')
  return body.message.content
}

export async function draftPrototypeBrief(request: DiscoveryRequest): Promise<PrototypeBrief> {
  const body = await postJson<{ brief?: PrototypeBrief }>('/api/brief', request)
  if (!body.brief) throw new Error('Could not prepare prototype brief')
  return body.brief
}

export async function generateConceptImage(brief: PrototypeBrief): Promise<Blob> {
  const response = await fetch('/api/images/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(brief),
  })

  if (!response.ok) {
    const body = await response.json().catch(() => null) as { detail?: string } | null
    throw new Error(body?.detail ?? `Request failed (${response.status})`)
  }

  const image = await response.blob()
  if (!image.type.startsWith('image/')) throw new Error('Server returned invalid image data')
  return image
}

function createOpenScadForm(image: Blob, brief: PrototypeBrief): FormData {
  const form = new FormData()
  form.append('image', image, `concept.${image.type.split('/')[1] ?? 'png'}`)
  form.append('brief_json', JSON.stringify(brief))
  return form
}

async function readOpenScadError(response: Response): Promise<Error> {
  const body = await response.json().catch(() => null) as { detail?: string } | null
  return new Error(body?.detail ?? `Request failed (${response.status})`)
}

export async function generatePrintPlan(image: Blob, brief: PrototypeBrief): Promise<PrintPlan> {
  const response = await fetch('/api/openscad/plan', {
    method: 'POST',
    body: createOpenScadForm(image, brief),
  })
  if (!response.ok) throw await readOpenScadError(response)

  const body = await response.json() as { plan?: PrintPlan }
  if (!body.plan?.parts?.length) throw new Error('Gemini returned an empty print plan')
  return body.plan
}

export async function generatePrintPart(
  image: Blob,
  brief: PrototypeBrief,
  plan: PrintPlan,
  partId: string,
): Promise<string> {
  const form = createOpenScadForm(image, brief)
  form.append('plan_json', JSON.stringify(plan))
  const response = await fetch(`/api/openscad/parts/${encodeURIComponent(partId)}/generate`, {
    method: 'POST',
    body: form,
  })
  if (!response.ok) throw await readOpenScadError(response)

  const body = await response.json() as { part_id?: string; code?: string }
  if (body.part_id !== partId || !body.code?.trim()) throw new Error('Gemini returned invalid part code')
  return body.code
}

export async function downloadPrintBundle(
  plan: PrintPlan,
  partCodes: Record<string, string>,
  assemblyCode: string,
): Promise<Blob> {
  const response = await fetch('/api/openscad/bundle', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ plan, part_codes: partCodes, assembly_code: assemblyCode }),
  })
  if (!response.ok) throw await readOpenScadError(response)
  return response.blob()
}
