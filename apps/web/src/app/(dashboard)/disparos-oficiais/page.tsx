'use client'

import { useEffect, useState, type FormEvent } from 'react'
import { api } from '@/lib/api'
import { useCampaignsPilotAccess } from '@/hooks/use-campaigns-pilot-access'

type Campaign = { id: string; name: string; status: string; counts: Record<'queued' | 'sent' | 'delivered' | 'read' | 'replied' | 'failed', number> }
type Overview = { campaigns: Campaign[]; lists: { id: string; name: string }[]; templates: { id: string; name: string; status: string }[] }
type Relay<T> = { data: { ok: true; result: T } | { ok: false; message: string } }

export default function CampaignsPilotPage() {
  const allowed = useCampaignsPilotAccess()
  const [overview, setOverview] = useState<Overview | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!allowed) { setOverview(null); return }
    let current = true
    async function refresh() {
      try {
        const { data } = await api.get('campaigns-pilot/overview', { retry: 0 }).json<Relay<Overview>>()
        if (!current) return
        if (data.ok) setOverview(data.result)
        else { setOverview(null); setError(data.message) }
      } catch {
        if (current) { setOverview(null); setError('Disparos oficiais indisponíveis para esta conta.') }
      }
    }
    void refresh()
    const timer = window.setInterval(refresh, 4000)
    return () => { current = false; window.clearInterval(timer) }
  }, [allowed])

  async function run(path: string, json?: object) {
    setBusy(true)
    setError('')
    try {
      const { data } = await api.post(path, { json, retry: 0 }).json<Relay<unknown>>()
      if (!data.ok) setError(data.message)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível executar a simulação.')
    } finally { setBusy(false) }
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    void run('campaigns-pilot/campaigns', { name: form.get('name'), templateId: form.get('templateId'), listId: form.get('listId'), budgetLimit: Number(form.get('budgetLimit')) })
  }

  return <section className="space-y-5 p-6">
    <h1 className="text-2xl font-semibold">Disparos oficiais</h1>
    {!allowed && <p>Acesso sujeito à liberação para a sua conta.</p>}
    {allowed && <p>Modo simulado. Use somente dados fictícios.</p>}
    {allowed && error && <p role="alert">{error}</p>}
    {allowed && overview && <>
      <form className="flex flex-wrap gap-3" onSubmit={create}>
        <input className="rounded border p-2" name="name" aria-label="Nome da campanha" placeholder="Nome da campanha" required maxLength={100} />
        <select className="rounded border p-2" name="templateId" aria-label="Template" required>{overview.templates.filter(t => t.status === 'APPROVED').map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
        <select className="rounded border p-2" name="listId" aria-label="Lista" required>{overview.lists.map(list => <option key={list.id} value={list.id}>{list.name}</option>)}</select>
        <input className="w-32 rounded border p-2" name="budgetLimit" aria-label="Limite de orçamento em USD" type="number" min="0" step="0.01" defaultValue="5" required />
        <button className="rounded bg-primary px-3 py-2 text-primary-foreground" disabled={busy}>Enfileirar simulação</button>
      </form>
      <div className="space-y-3" aria-live="polite">{overview.campaigns.map(campaign => <article className="rounded border p-3" key={campaign.id}>
        <h2 className="font-semibold">{campaign.name}</h2>
        <p>{campaign.counts.sent}/{campaign.counts.queued} aceitos · {campaign.counts.delivered} entregues · {campaign.counts.read} lidos · {campaign.counts.replied} respostas · {campaign.counts.failed} falhas</p>
        {campaign.status === 'completed' && campaign.counts.sent > 0 && <button className="mt-2 rounded border px-3 py-2" disabled={busy} onClick={() => void run(`campaigns-pilot/campaigns/${encodeURIComponent(campaign.id)}/simulate`)}>Simular resultados</button>}
      </article>)}</div>
    </>}
  </section>
}
