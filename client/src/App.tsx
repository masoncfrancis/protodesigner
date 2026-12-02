import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import './App.css'
import { draftPrototypeBrief, downloadPrintBundle, generateConceptImage, generatePrintPart, generatePrintPlan, sendChat } from './lib/llmClient'
import type { PrintPlan, PrintPart, PrototypeBrief } from './lib/llmClient'

type Message = {
  id: number
  role: 'assistant' | 'user'
  text: string
}

type Generation = {
  id: string
  imageUrl: string
  imageBlob: Blob
  brief: PrototypeBrief
  printPlan?: PrintPlan
  partCodes?: Record<string, string>
  partErrors?: Record<string, string>
}

type PartGenerationProgress = {
  generationId: string
  completed: number
  total: number
  activePartIds: string[]
}

type VisualizerView = 'brief' | 'image' | 'history'
type GenerationTab = 'brief' | 'plan' | 'files'

const stages = [
  'Form',
  'Scale & placement',
  'Interaction',
  'Materials & finish',
  'Build constraints',
]

const prompts = [
  {
    text: 'What overall shape or product reference feels close? Describe the silhouette you imagine.',
    suggestions: ['Small rounded desktop device', 'Handheld, like a remote', 'Flat wall-mounted unit'],
  },
  {
    text: 'How large should it feel, and where or how will it sit, mount, or be held?',
    suggestions: ['Palm-sized', 'Sits on a desk', 'Mounts to a wall'],
  },
  {
    text: 'What physical controls, display, indicators, or ports should be visible—and where?',
    suggestions: ['One simple button', 'Small display on front', 'Ports on the back'],
  },
  {
    text: 'What material, surface, and color direction should the enclosure have?',
    suggestions: ['Matte dark plastic', 'Brushed metal', 'Warm, soft-touch finish'],
  },
  {
    text: 'Any build constraints or durability needs that should shape the enclosure?',
    suggestions: ['3D-printed shell', 'Visible assembly screws', 'Splash-resistant'],
  },
]

const initialMessages: Message[] = [
  {
    id: 1,
    role: 'assistant',
    text: 'Let’s shape the physical prototype: its silhouette, scale, feel, and enclosure details. Function matters only where it changes the form.',
  },
  {
    id: 2,
    role: 'assistant',
    text: 'What kind of object do you picture? A rough shape or product reference is a great place to start.',
  },
]

const PART_GENERATION_CONCURRENCY = 3

const briefFields: { key: keyof PrototypeBrief; label: string }[] = [
  { key: 'product_purpose', label: 'Purpose (brief context)' },
  { key: 'overall_form_and_silhouette', label: 'Overall form and silhouette' },
  { key: 'size_and_proportions', label: 'Size and proportions' },
  { key: 'orientation_and_placement', label: 'Orientation and placement' },
  { key: 'handling_and_ergonomics', label: 'Handling and ergonomics' },
  { key: 'internal_fit_constraints', label: 'Internal fit constraints' },
  { key: 'controls_and_indicators', label: 'Controls and indicators' },
  { key: 'ports_and_connectors', label: 'Ports and connectors' },
  { key: 'materials_and_finish', label: 'Materials and finish' },
  { key: 'color_palette', label: 'Color palette' },
  { key: 'seams_and_construction', label: 'Seams and construction' },
  { key: 'manufacturing_and_durability', label: 'Manufacturing and durability' },
  { key: 'visual_direction', label: 'Visual direction' },
]

function App() {
  const [messages, setMessages] = useState(initialMessages)
  const [input, setInput] = useState('')
  const [darkMode, setDarkMode] = useState(true)
  const [isSending, setIsSending] = useState(false)
  const [error, setError] = useState('')
  const [activeStage, setActiveStage] = useState(0)
  const [discoveryComplete, setDiscoveryComplete] = useState(false)
  const [summary, setSummary] = useState({
    overall_form: 'Not defined yet',
    size_and_placement: 'Not defined yet',
    interaction_and_controls: 'Not defined yet',
    materials_and_finish: 'Not defined yet',
    build_constraints: 'Not defined yet',
  })
  const [visualizationOpen, setVisualizationOpen] = useState(false)
  const [isPreparingBrief, setIsPreparingBrief] = useState(false)
  const [isGeneratingImage, setIsGeneratingImage] = useState(false)
  const [visualizationError, setVisualizationError] = useState('')
  const [briefDraft, setBriefDraft] = useState<PrototypeBrief | null>(null)
  const [briefSourceGenerationId, setBriefSourceGenerationId] = useState<string | null>(null)
  const [generations, setGenerations] = useState<Generation[]>([])
  const [selectedGenerationId, setSelectedGenerationId] = useState<string | null>(null)
  const [visualizerView, setVisualizerView] = useState<VisualizerView>('brief')
  const [generationTab, setGenerationTab] = useState<GenerationTab>('brief')
  const [generatingOpenScadId, setGeneratingOpenScadId] = useState<string | null>(null)
  const [generatingPartsId, setGeneratingPartsId] = useState<string | null>(null)
  const [generatingPartKeys, setGeneratingPartKeys] = useState<string[]>([])
  const [partGenerationProgress, setPartGenerationProgress] = useState<PartGenerationProgress | null>(null)
  const [printPlanError, setPrintPlanError] = useState('')
  const [activeFileId, setActiveFileId] = useState('assembly')
  const [isDownloadingBundle, setIsDownloadingBundle] = useState(false)
  const [bundleError, setBundleError] = useState('')
  const [codeCopied, setCodeCopied] = useState(false)
  const imageUrls = useRef<string[]>([])

  useEffect(() => {
    const urls = imageUrls.current
    return () => urls.forEach((url) => URL.revokeObjectURL(url))
  }, [])

  const addMessage = async (text: string) => {
    if (!text.trim()) return

    const trimmedText = text.trim()
    const userMessage = { id: Date.now(), role: 'user' as const, text: trimmedText }
    const history = [...messages, userMessage]
    const nextSummary = {
      ...summary,
      ...(activeStage === 0 ? { overall_form: trimmedText } : {}),
      ...(activeStage === 1 ? { size_and_placement: trimmedText } : {}),
      ...(activeStage === 2 ? { interaction_and_controls: trimmedText } : {}),
      ...(activeStage === 3 ? { materials_and_finish: trimmedText } : {}),
      ...(activeStage === 4 ? { build_constraints: trimmedText } : {}),
    }
    setMessages((current) => [...current, userMessage])
    setIsSending(true)
    setError('')
    setSummary(nextSummary)
    setInput('')

    try {
      const reply = await sendChat({
        messages: history.map(({ role, text: content }) => ({ role, content })),
        stage: stages[activeStage],
        summary: nextSummary,
      })
      setMessages((current) => [...current, { id: Date.now(), role: 'assistant', text: reply }])
      if (activeStage === stages.length - 1) setDiscoveryComplete(true)
      else setActiveStage((current) => current + 1)
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Could not reach the design guide')
    } finally {
      setIsSending(false)
    }
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void addMessage(input)
  }

  const startVisualization = async () => {
    setVisualizationOpen(true)
    setVisualizerView('brief')
    setIsPreparingBrief(true)
    setVisualizationError('')
    setBriefDraft(null)
    setBriefSourceGenerationId(null)
    try {
      setBriefDraft(await draftPrototypeBrief({
        messages: messages.map(({ role, text: content }) => ({ role, content })),
        stage: stages[activeStage],
        summary,
      }))
    } catch (requestError) {
      setVisualizationError(requestError instanceof Error ? requestError.message : 'Could not prepare prototype brief')
    } finally {
      setIsPreparingBrief(false)
    }
  }

  const generateFromBrief = async (brief: PrototypeBrief) => {
    setIsGeneratingImage(true)
    setVisualizationError('')
    try {
      const imageBlob = await generateConceptImage(brief)
      const imageUrl = URL.createObjectURL(imageBlob)
      imageUrls.current.push(imageUrl)
      const generation = { id: crypto.randomUUID(), imageUrl, imageBlob, brief: { ...brief } }
      setGenerations((current) => [...current, generation])
      setSelectedGenerationId(generation.id)
      setVisualizerView('image')
      setBriefSourceGenerationId(null)
    } catch (requestError) {
      setVisualizationError(requestError instanceof Error ? requestError.message : 'Could not generate concept image')
    } finally {
      setIsGeneratingImage(false)
    }
  }

  const createConceptImage = () => {
    if (briefDraft) void generateFromBrief(briefDraft)
  }

  const openGenerationHistory = () => {
    setVisualizationOpen(true)
    setVisualizerView('history')
    setVisualizationError('')
  }

  const openGeneration = (id: string) => {
    setSelectedGenerationId(id)
    setVisualizerView('image')
    setGenerationTab('brief')
    setVisualizationError('')
    setPrintPlanError('')
    setBundleError('')
  }

  const generatePrintPlanForGeneration = async (generation: Generation) => {
    setGeneratingOpenScadId(generation.id)
    setPrintPlanError('')
    setCodeCopied(false)
    try {
      const plan = await generatePrintPlan(generation.imageBlob, generation.brief)
      setGenerations((current) => current.map((item) => item.id === generation.id
        ? { ...item, printPlan: plan, partCodes: {}, partErrors: {} }
        : item))
      setActiveFileId('assembly')
      setGenerationTab('plan')
    } catch (requestError) {
      setPrintPlanError(requestError instanceof Error ? requestError.message : 'Could not create a print plan')
    } finally {
      setGeneratingOpenScadId(null)
    }
  }

  const savePrintPlan = (generationId: string, update: (plan: PrintPlan) => PrintPlan) => {
    setGenerations((current) => current.map((item) => item.id === generationId && item.printPlan
      ? { ...item, printPlan: update(item.printPlan), partCodes: {}, partErrors: {} }
      : item))
  }

  const updatePrintPart = (generationId: string, partId: string, update: (part: PrintPart) => PrintPart) => {
    savePrintPlan(generationId, (plan) => {
      const parts = plan.parts.map((part) => part.id === partId ? update(part) : part)
      return { ...plan, parts, strategy: parts.length > 1 ? 'multi_part' : 'single_piece' }
    })
  }

  const addPrintPart = (generation: Generation) => {
    if (!generation.printPlan || generation.printPlan.parts.length >= 6) return
    let suffix = generation.printPlan.parts.length + 1
    let id = `part_${suffix}`
    while (generation.printPlan.parts.some((part) => part.id === id)) {
      suffix += 1
      id = `part_${suffix}`
    }
    const newPart: PrintPart = {
      id,
      name: `Part ${suffix}`,
      description: 'Describe the geometry and role of this printable part.',
      print_orientation: 'Choose a stable orientation on the build plate.',
      joining_method: 'Describe how this part attaches to the others.',
      assembly_notes: 'Add any fit or assembly notes.',
      position_mm: [0, 0, 0],
      rotation_deg: [0, 0, 0],
    }
    savePrintPlan(generation.id, (plan) => ({
      ...plan,
      strategy: 'multi_part',
      parts: [...plan.parts, newPart],
    }))
  }

  const removePrintPart = (generation: Generation, partId: string) => {
    if (!generation.printPlan || generation.printPlan.parts.length <= 1) return
    savePrintPlan(generation.id, (plan) => {
      const parts = plan.parts.filter((part) => part.id !== partId)
      return {
        ...plan,
        parts,
        strategy: parts.length > 1 ? 'multi_part' : 'single_piece',
      }
    })
    setGenerations((current) => current.map((item) => {
      if (item.id !== generation.id) return item
      const partCodes = { ...item.partCodes }
      const partErrors = { ...item.partErrors }
      delete partCodes[partId]
      delete partErrors[partId]
      return { ...item, partCodes, partErrors }
    }))
  }

  const generatePartForGeneration = async (generation: Generation, partId: string) => {
    if (!generation.printPlan) return
    const key = `${generation.id}:${partId}`
    setGeneratingPartKeys((current) => current.includes(key) ? current : [...current, key])
    setPrintPlanError('')
    try {
      const code = await generatePrintPart(generation.imageBlob, generation.brief, generation.printPlan, partId)
      setGenerations((current) => current.map((item) => {
        if (item.id !== generation.id) return item
        const partErrors = { ...item.partErrors }
        delete partErrors[partId]
        return { ...item, partCodes: { ...item.partCodes, [partId]: code }, partErrors }
      }))
    } catch (requestError) {
      const message = requestError instanceof Error ? requestError.message : 'Could not generate this part'
      setGenerations((current) => current.map((item) => item.id === generation.id
        ? { ...item, partErrors: { ...item.partErrors, [partId]: message } }
        : item))
    } finally {
      setGeneratingPartKeys((current) => current.filter((partKey) => partKey !== key))
    }
  }

  const generateAllParts = async (generation: Generation) => {
    if (!generation.printPlan || generatingPartsId !== null || generatingPartKeys.length > 0) return
    const partsToGenerate = generation.printPlan.parts.filter((part) => !generation.partCodes?.[part.id])
    if (partsToGenerate.length === 0) {
      setGenerationTab('files')
      return
    }

    setGeneratingPartsId(generation.id)
    setPrintPlanError('')
    setPartGenerationProgress({
      generationId: generation.id,
      completed: 0,
      total: partsToGenerate.length,
      activePartIds: [],
    })
    const workerCount = Math.min(PART_GENERATION_CONCURRENCY, partsToGenerate.length)
    const workerParts = Array.from({ length: workerCount }, (_, workerIndex) =>
      partsToGenerate.filter((_, partIndex) => partIndex % workerCount === workerIndex))
    const generateWorkerParts = async (parts: PrintPart[]) => {
      for (const part of parts) {
        setPartGenerationProgress((current) => current?.generationId === generation.id
          ? { ...current, activePartIds: [...current.activePartIds, part.id] }
          : current)
        await generatePartForGeneration(generation, part.id)
        setPartGenerationProgress((current) => current?.generationId === generation.id
          ? {
              ...current,
              completed: current.completed + 1,
              activePartIds: current.activePartIds.filter((partId) => partId !== part.id),
            }
          : current)
      }
    }

    try {
      await Promise.all(workerParts.map((parts) => generateWorkerParts(parts)))
    } finally {
      setGeneratingPartsId(null)
    }
    if (selectedGenerationId === generation.id) setGenerationTab('files')
  }

  const createAssemblyCode = (plan: PrintPlan) => [
    '// Generated assembly preview. Keep this file beside the part .scad files.',
    '$fn = 48;',
    '',
    ...plan.parts.map((part) => `include <${part.id}.scad>;`),
    '',
    ...plan.parts.flatMap((part) => [
      `// ${part.name}`,
      `translate([${part.position_mm.join(', ')}]) rotate([${part.rotation_deg.join(', ')}]) part_${part.id}();`,
    ]),
    '',
  ].join('\n')

  const downloadBundle = async (generation: Generation) => {
    if (!generation.printPlan || !generation.partCodes) return
    setIsDownloadingBundle(true)
    setBundleError('')
    try {
      const bundle = await downloadPrintBundle(
        generation.printPlan,
        generation.partCodes,
        createAssemblyCode(generation.printPlan),
      )
      const url = URL.createObjectURL(bundle)
      const link = document.createElement('a')
      link.href = url
      link.download = `protodesigner-concept-${selectedGenerationNumber}.zip`
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (requestError) {
      setBundleError(requestError instanceof Error ? requestError.message : 'Could not create the file bundle')
    } finally {
      setIsDownloadingBundle(false)
    }
  }

  const copyOpenScad = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code)
      setCodeCopied(true)
      setPrintPlanError('')
    } catch {
      setPrintPlanError('Clipboard unavailable; download the .scad file instead.')
    }
  }

  const editSelectedBrief = () => {
    const generation = generations.find(({ id }) => id === selectedGenerationId)
    if (!generation) return
    setBriefDraft({ ...generation.brief })
    setBriefSourceGenerationId(generation.id)
    setVisualizerView('brief')
    setVisualizationError('')
  }

  const cancelBrief = () => {
    if (briefSourceGenerationId) {
      setBriefDraft(null)
      setBriefSourceGenerationId(null)
      setVisualizerView('image')
      setVisualizationError('')
    } else {
      setVisualizationOpen(false)
      setBriefDraft(null)
    }
  }

  const closeVisualizer = () => {
    setVisualizationOpen(false)
    setBriefDraft(null)
    setBriefSourceGenerationId(null)
  }

  const currentPrompt = prompts[activeStage]
  const selectedGeneration = generations.find(({ id }) => id === selectedGenerationId)
  const selectedGenerationNumber = generations.findIndex(({ id }) => id === selectedGenerationId) + 1
  const selectedFileCode = selectedGeneration?.printPlan
    ? activeFileId === 'assembly'
      ? createAssemblyCode(selectedGeneration.printPlan)
      : selectedGeneration.partCodes?.[activeFileId] ?? ''
    : ''
  const allPartsGenerated = Boolean(selectedGeneration?.printPlan?.parts.every((part) => selectedGeneration.partCodes?.[part.id]))
  const missingPartCount = selectedGeneration?.printPlan?.parts.filter((part) => !selectedGeneration.partCodes?.[part.id]).length ?? 0
  const selectedPartGenerationProgress = partGenerationProgress?.generationId === selectedGeneration?.id
    ? partGenerationProgress
    : null

  return (
    <main className={`app-shell ${darkMode ? 'dark' : ''}`}>
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">✦</div>
          <span>ProtoDesigner</span>
        </div>
        <div className="project-name">Untitled prototype <span>·</span> <strong>Draft</strong></div>
        <div className="top-actions">
          <button className="icon-button" type="button" aria-label="Help">?</button>
          <button className="save-button" type="button"><span className="save-dot" /> Saved</button>
          {generations.length > 0 && <button className="history-top-button" type="button" onClick={openGenerationHistory}>History ({generations.length})</button>}
          <button className="visualize-top-button" type="button" disabled={isSending || isPreparingBrief} onClick={() => void startVisualization()}>Visualize idea <span>↗</span></button>
          <button className="theme-toggle" type="button" onClick={() => setDarkMode((current) => !current)} aria-label={`Switch to ${darkMode ? 'light' : 'dark'} mode`}>
            {darkMode ? '☼ Light' : '☾ Dark'}
          </button>
        </div>
      </header>

      <div className="workspace">
        <aside className="sidebar">
          <div className="sidebar-heading">
            <div>
              <p className="eyebrow">Prototype brief</p>
              <h1>Shape the idea</h1>
            </div>
            <span className="completion">{discoveryComplete ? 'Done' : `${activeStage + 1}/5`}</span>
          </div>
          <div className="progress-track"><span style={{ width: `${((activeStage + 1) / stages.length) * 100}%` }} /></div>
          <nav className="stage-list" aria-label="Discovery stages">
            {stages.map((stage, index) => (
                <button className={`stage ${index === activeStage ? 'active' : ''} ${index < activeStage || discoveryComplete ? 'complete' : ''}`} type="button" key={stage} onClick={() => { setActiveStage(index); setDiscoveryComplete(false) }}>
                <span className="stage-number">{index < activeStage ? '✓' : `0${index + 1}`}</span>
                <span>{stage}</span>
              </button>
            ))}
          </nav>
          <div className="sidebar-note">
            <div className="sparkle">✦</div>
            <p><strong>Good to know</strong><br />There are no wrong answers. We’re building a useful starting point for your first physical prototype.</p>
          </div>
        </aside>

        <section className="chat-panel" aria-label="Prototype discovery chat">
          <div className="chat-header">
            <div className="ai-avatar">✦</div>
            <div><h2>Design guide</h2><p><span className="online-dot" /> {discoveryComplete ? 'Physical design pass complete' : 'Focused on physical form'}</p></div>
            <button className="more-button" type="button" aria-label="More options">•••</button>
          </div>

          <div className="messages" aria-live="polite">
            <div className="date-divider"><span>Today</span></div>
            {messages.map((message) => (
              <div className={`message-row ${message.role}`} key={message.id}>
                {message.role === 'assistant' && <div className="mini-avatar">✦</div>}
                <div className="message-content">
                  <div className="message-bubble">{message.text}</div>
                  <span className="message-time">{message.role === 'assistant' ? 'Design guide' : 'You'} · now</span>
                </div>
              </div>
            ))}
            {isSending && <div className="typing-indicator"><div className="mini-avatar">✦</div><span>Design guide is thinking…</span></div>}
            {!discoveryComplete && currentPrompt && <div className="suggestion-block">
              <p>Or pick a starting point</p>
              <div className="suggestions">
                {currentPrompt.suggestions.map((suggestion) => <button type="button" key={suggestion} disabled={isSending} onClick={() => void addMessage(suggestion)}>{suggestion}<span>↗</span></button>)}
              </div>
            </div>}
          </div>

          {error && <div className="chat-error" role="alert">{error} <button type="button" onClick={() => setError('')}>Dismiss</button></div>}
          {discoveryComplete ? <div className="discovery-complete"><span>✓</span><p><strong>Physical design pass complete.</strong><br />Review the brief or visualize now. You can still add details if you want.</p><button type="button" onClick={() => setDiscoveryComplete(false)}>Continue refining</button></div> : <form className="composer" onSubmit={handleSubmit}>
            <textarea disabled={isSending} value={input} onChange={(event) => setInput(event.target.value)} placeholder={isSending ? 'Waiting for the design guide…' : 'Describe the shape or enclosure details...'} rows={1} aria-label="Your message" onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void addMessage(input) } }} />
            <div className="composer-actions"><button type="button" className="attach-button" aria-label="Attach a file">＋</button><span>Shift + Enter for new line</span><button disabled={isSending} type="submit" className="send-button" aria-label="Send message">↑</button></div>
          </form>}
        </section>

        <aside className="brief-panel">
          <div className="brief-header"><div><p className="eyebrow">Physical design</p><h2>Your enclosure, so far</h2></div><button type="button" className="edit-button">Edit</button></div>
          <p className="brief-intro">Shape, scale, interaction, and finish lead. Function stays supporting context.</p>
          <div className="summary-list">
            <SummaryItem label="Overall form" value={summary.overall_form} icon="◇" />
            <SummaryItem label="Size & placement" value={summary.size_and_placement} icon="⌂" />
            <SummaryItem label="Controls & ports" value={summary.interaction_and_controls} icon="◎" />
            <SummaryItem label="Materials & finish" value={summary.materials_and_finish} icon="▣" />
            <SummaryItem label="Build constraints" value={summary.build_constraints} icon="⌁" />
          </div>
          <div className="next-step"><span className="next-icon">✦</span><div><p className="eyebrow">Ready when you are</p><strong>See the enclosure take shape</strong><p>You can generate a concept now, even if some details are still open.</p></div></div>
          <button className="continue-button" type="button" disabled={isSending || isPreparingBrief} onClick={() => void startVisualization()}>Review physical brief <span>→</span></button>
        </aside>
      </div>

      {visualizationOpen && <div className="visualize-backdrop">
        <section className="visualize-dialog" role="dialog" aria-modal="true" aria-labelledby="visualize-title">
          <header className="visualize-dialog-header">
            <div><p className="eyebrow">From conversation to concept</p><h2 id="visualize-title">{visualizerView === 'history' ? 'Generation history' : visualizerView === 'image' ? `Concept ${selectedGenerationNumber}` : 'Review your physical design brief'}</h2></div>
            <button type="button" className="dialog-close" aria-label="Close" onClick={closeVisualizer}>×</button>
          </header>
          <div className={`visualize-content ${visualizerView === 'image' ? 'image-mode' : ''}`}>
          {visualizerView === 'brief' && <p className="visualize-intro">Check or edit what the design guide gathered. Missing details stay marked as unspecified; they won’t block image generation.</p>}
          {visualizerView === 'history' && <div className="generation-grid">
            {generations.map((generation, index) => <button type="button" className="generation-card" key={generation.id} onClick={() => openGeneration(generation.id)}>
              <img src={generation.imageUrl} alt={`Generated concept ${index + 1}`} />
              <span className="generation-card-copy"><strong>Concept {index + 1}</strong><small>{generation.brief.overall_form_and_silhouette}</small><small>{generation.brief.size_and_proportions}</small>{generation.printPlan && <small className="code-ready">{Object.keys(generation.partCodes ?? {}).length}/{generation.printPlan.parts.length} parts generated</small>}</span>
              <span className="generation-card-arrow">→</span>
            </button>)}
          </div>}
          {visualizerView === 'brief' && isPreparingBrief && <div className="visualize-loading"><span className="loading-orbit" />Preparing your brief…</div>}
          {visualizerView === 'brief' && !isPreparingBrief && briefDraft && <div className="brief-editor">
            {briefFields.map(({ key, label }) => <label className="brief-field" key={key}>
              <span>{label}</span>
              <textarea disabled={isGeneratingImage} value={briefDraft[key]} rows={2} onChange={(event) => setBriefDraft((current) => current ? { ...current, [key]: event.target.value } : current)} />
            </label>)}
          </div>}
          {isGeneratingImage && <div className="visualize-loading"><span className="loading-orbit" />Generating concept image with Gemini…</div>}
          {visualizerView === 'image' && selectedGeneration && <div className="generation-detail">
            <div className="generated-image-wrap"><img src={selectedGeneration.imageUrl} alt={`Generated concept ${selectedGenerationNumber} for your electronic product prototype`} /><p>AI-generated concept image · Use as a starting point, not a manufacturing specification.</p></div>
            <div className="generation-brief">
              <div className="generation-tabs" role="tablist" aria-label="Generation details">
                <button type="button" role="tab" aria-selected={generationTab === 'brief'} className={generationTab === 'brief' ? 'active' : ''} onClick={() => setGenerationTab('brief')}>Brief</button>
                {selectedGeneration.printPlan && <>
                  <button type="button" role="tab" aria-selected={generationTab === 'plan'} className={generationTab === 'plan' ? 'active' : ''} onClick={() => setGenerationTab('plan')}>Print plan</button>
                  <button type="button" role="tab" aria-selected={generationTab === 'files'} className={generationTab === 'files' ? 'active' : ''} onClick={() => setGenerationTab('files')}>Files</button>
                </>}
              </div>
              {generationTab === 'brief' && <>
                <p className="eyebrow">Brief for concept {selectedGenerationNumber}</p>
                {briefFields.map(({ key, label }) => <div className="generation-brief-item" key={key}><span>{label}</span><p>{selectedGeneration.brief[key]}</p></div>)}
              </>}
              {generationTab === 'plan' && selectedGeneration.printPlan && <div className="print-plan-editor">
                <p className="print-plan-summary">{selectedGeneration.printPlan.rationale}</p>
                <label className="print-plan-field"><span>Assembly overview</span><textarea disabled={generatingPartsId === selectedGeneration.id} value={selectedGeneration.printPlan.assembly_overview} onChange={(event) => savePrintPlan(selectedGeneration.id, (plan) => ({ ...plan, assembly_overview: event.target.value }))} rows={2} /></label>
                {selectedGeneration.printPlan.parts.map((part, index) => <section className="print-part-card" key={part.id}>
                  <header><strong>Part {index + 1}</strong>{selectedGeneration.printPlan!.parts.length > 1 && <button type="button" disabled={generatingPartsId === selectedGeneration.id} onClick={() => removePrintPart(selectedGeneration, part.id)}>Remove</button>}</header>
                  <label className="print-plan-field"><span>Part name</span><input disabled={generatingPartsId === selectedGeneration.id} value={part.name} onChange={(event) => updatePrintPart(selectedGeneration.id, part.id, (current) => ({ ...current, name: event.target.value }))} /></label>
                  <label className="print-plan-field"><span>Geometry and purpose</span><textarea disabled={generatingPartsId === selectedGeneration.id} value={part.description} rows={2} onChange={(event) => updatePrintPart(selectedGeneration.id, part.id, (current) => ({ ...current, description: event.target.value }))} /></label>
                  <label className="print-plan-field"><span>Print orientation</span><textarea disabled={generatingPartsId === selectedGeneration.id} value={part.print_orientation} rows={2} onChange={(event) => updatePrintPart(selectedGeneration.id, part.id, (current) => ({ ...current, print_orientation: event.target.value }))} /></label>
                  <label className="print-plan-field"><span>Joining method</span><textarea disabled={generatingPartsId === selectedGeneration.id} value={part.joining_method} rows={2} onChange={(event) => updatePrintPart(selectedGeneration.id, part.id, (current) => ({ ...current, joining_method: event.target.value }))} /></label>
                  <label className="print-plan-field"><span>Assembly notes</span><textarea disabled={generatingPartsId === selectedGeneration.id} value={part.assembly_notes} rows={2} onChange={(event) => updatePrintPart(selectedGeneration.id, part.id, (current) => ({ ...current, assembly_notes: event.target.value }))} /></label>
                  <div className="coordinate-fields">
                    <span>Assembled position (mm)</span>
                    {part.position_mm.map((value, axis) => <label key={`position-${axis}`}><span>{['X', 'Y', 'Z'][axis]}</span><input type="number" disabled={generatingPartsId === selectedGeneration.id} value={value} onChange={(event) => updatePrintPart(selectedGeneration.id, part.id, (current) => {
                      const position = [...current.position_mm] as [number, number, number]
                      position[axis] = Number(event.target.value)
                      return { ...current, position_mm: position }
                    })} /></label>)}
                  </div>
                  <div className="coordinate-fields">
                    <span>Assembled rotation (degrees)</span>
                    {part.rotation_deg.map((value, axis) => <label key={`rotation-${axis}`}><span>{['X', 'Y', 'Z'][axis]}</span><input type="number" disabled={generatingPartsId === selectedGeneration.id} value={value} onChange={(event) => updatePrintPart(selectedGeneration.id, part.id, (current) => {
                      const rotation = [...current.rotation_deg] as [number, number, number]
                      rotation[axis] = Number(event.target.value)
                      return { ...current, rotation_deg: rotation }
                    })} /></label>)}
                  </div>
                </section>)}
                <button type="button" className="add-part-button" disabled={generatingPartsId === selectedGeneration.id || selectedGeneration.printPlan.parts.length >= 6} onClick={() => addPrintPart(selectedGeneration)}>＋ Add part</button>
              </div>}
              {generationTab === 'files' && selectedGeneration.printPlan && <div className="generated-files">
                {!allPartsGenerated && <button type="button" className="bulk-generate-button" disabled={generatingPartsId !== null || generatingPartKeys.length > 0} onClick={() => void generateAllParts(selectedGeneration)}>
                  {generatingPartsId === selectedGeneration.id
                    ? `Generating parts (${selectedPartGenerationProgress?.completed ?? 0}/${selectedPartGenerationProgress?.total ?? missingPartCount})…`
                    : `Generate all missing parts (${missingPartCount})`}
                </button>}
                <div className="file-list">
                  <button type="button" className={activeFileId === 'assembly' ? 'active' : ''} onClick={() => setActiveFileId('assembly')}><span>assembly.scad</span><small>Preview full assembled model</small></button>
                  {selectedGeneration.printPlan.parts.map((part) => <div className="generated-file-row" key={part.id}>
                    <button type="button" className={activeFileId === part.id ? 'active' : ''} onClick={() => setActiveFileId(part.id)}><span>{part.name}</span><small>{generatingPartKeys.includes(`${selectedGeneration.id}:${part.id}`) ? 'Generating…' : selectedGeneration.partCodes?.[part.id] ? 'Code ready' : selectedGeneration.partErrors?.[part.id] ? 'Generation failed' : 'Not generated'}</small></button>
                    <button type="button" disabled={generatingPartKeys.length > 0 || generatingPartsId !== null} onClick={() => void generatePartForGeneration(selectedGeneration, part.id)}>{generatingPartKeys.includes(`${selectedGeneration.id}:${part.id}`) ? 'Generating…' : selectedGeneration.partCodes?.[part.id] ? 'Regenerate' : selectedGeneration.partErrors?.[part.id] ? 'Retry' : 'Generate'}</button>
                  </div>)}
                </div>
                {activeFileId === 'assembly' || selectedGeneration.partCodes?.[activeFileId] ? <>
                  <div className="code-actions">
                    <button type="button" onClick={() => void copyOpenScad(selectedFileCode)}>{codeCopied ? 'Copied' : 'Copy code'}</button>
                    <a href={`data:text/plain;charset=utf-8,${encodeURIComponent(selectedFileCode)}`} download={activeFileId === 'assembly' ? 'assembly.scad' : `${activeFileId}.scad`}>Download .scad</a>
                  </div>
                  <pre className="openscad-code"><code>{selectedFileCode}</code></pre>
                </> : <p className="file-empty-state">Generate this part to review or download its OpenSCAD source.</p>}
                {selectedGeneration.printPlan.parts.map((part) => selectedGeneration.partErrors?.[part.id] && <p className="visualize-error" role="alert" key={part.id}>{part.name}: {selectedGeneration.partErrors[part.id]}</p>)}
                {allPartsGenerated && <button type="button" className="bundle-download" disabled={isDownloadingBundle} onClick={() => void downloadBundle(selectedGeneration)}>{isDownloadingBundle ? 'Preparing ZIP…' : 'Download complete ZIP bundle'}</button>}
                {bundleError && <p className="visualize-error" role="alert">{bundleError}</p>}
                <p className="code-disclaimer">AI-generated geometry is an editable starting point, not a validated or manufacturing-ready model.</p>
              </div>}
              {generatingOpenScadId === selectedGeneration.id && <div className="code-loading"><span className="loading-orbit" />Thinking through printability and assembly…</div>}
              {generatingPartsId === selectedGeneration.id && selectedPartGenerationProgress && <div className="parts-progress" role="status">
                <div><span className="loading-orbit" />Generating parts · {selectedPartGenerationProgress.completed} of {selectedPartGenerationProgress.total} finished</div>
                <progress value={selectedPartGenerationProgress.completed} max={selectedPartGenerationProgress.total} />
                {selectedPartGenerationProgress.activePartIds.length > 0 && <small>In progress: {selectedPartGenerationProgress.activePartIds.map((partId) => selectedGeneration.printPlan?.parts.find((part) => part.id === partId)?.name ?? partId).join(', ')}</small>}
              </div>}
              {printPlanError && <p className="visualize-error" role="alert">{printPlanError}</p>}
            </div>
          </div>}
          {visualizationError && <p className="visualize-error" role="alert">{visualizationError}</p>}
          </div>
          <footer className="visualize-footer">
            {visualizerView === 'brief' && <>
              <button type="button" className="dialog-secondary" disabled={isGeneratingImage} onClick={cancelBrief}>{briefSourceGenerationId ? 'Cancel edits' : 'Back to chat'}</button>
              {briefDraft && <button type="button" className="dialog-primary" disabled={isPreparingBrief || isGeneratingImage} onClick={createConceptImage}>{isGeneratingImage ? 'Generating…' : 'Generate concept image'} <span>→</span></button>}
              {!briefDraft && !isPreparingBrief && <button type="button" className="dialog-primary" onClick={() => void startVisualization()}>Retry brief <span>→</span></button>}
            </>}
            {visualizerView === 'history' && <button type="button" className="dialog-secondary" onClick={closeVisualizer}>Back to chat</button>}
            {visualizerView === 'image' && selectedGeneration && <>
              <button type="button" className="dialog-secondary" onClick={() => setVisualizerView('history')}>Back to history</button>
              <a className="dialog-secondary download-image" href={selectedGeneration.imageUrl} download={`protodesigner-concept-${selectedGenerationNumber}.png`}>Download image</a>
              <button type="button" className="dialog-secondary" disabled={isGeneratingImage} onClick={editSelectedBrief}>Edit brief</button>
              <button type="button" className="dialog-primary" disabled={generatingOpenScadId !== null || generatingPartsId !== null} onClick={() => selectedGeneration.printPlan ? setGenerationTab('plan') : void generatePrintPlanForGeneration(selectedGeneration)}>{generatingOpenScadId === selectedGeneration.id ? 'Planning print…' : selectedGeneration.printPlan ? 'Review print plan' : 'Plan for printing'} <span>→</span></button>
              {generationTab === 'plan' && selectedGeneration.printPlan && <button type="button" className="dialog-primary" disabled={generatingPartsId !== null || generatingPartKeys.length > 0} onClick={() => void generateAllParts(selectedGeneration)}>{generatingPartsId === selectedGeneration.id ? `Generating ${selectedPartGenerationProgress?.completed ?? 0}/${selectedPartGenerationProgress?.total ?? 0}…` : allPartsGenerated ? 'View generated files' : 'Approve & generate all parts'} <span>→</span></button>}
              <button type="button" className="dialog-primary" disabled={isGeneratingImage} onClick={() => void generateFromBrief(selectedGeneration.brief)}>{isGeneratingImage ? 'Generating…' : 'Generate another'} <span>→</span></button>
            </>}
          </footer>
        </section>
      </div>}
    </main>
  )
}

function SummaryItem({ label, value, icon }: { label: string; value: string; icon: string }) {
  return <div className="summary-item"><span className="summary-icon">{icon}</span><div><p>{label}</p><strong>{value}</strong></div></div>
}

export default App
