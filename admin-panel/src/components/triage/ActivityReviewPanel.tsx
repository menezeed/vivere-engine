import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { X, ChevronLeft, ChevronRight, ExternalLink, Calendar, MapPin, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { ActivityService } from '@/services/ActivityService';
import { StatusBadge, VenueResolutionBadge, SourceBadge } from '@/components/shared/StatusBadge';
import { ReviewActions } from '@/components/shared/ReviewActions';
import { Badge, Skeleton } from '@/components/ui/index';
import { EligibilityPanel, EligibilityBadge, AudienceRestrictionBadge } from '@/components/eligibility/EligibilityPanel';
import { EligibilityReviewSection } from '@/components/eligibility/EligibilityReviewSection';
import type { ReviewAction } from '@/types/review';
import { scheduleLines, TRIAGE_TABS, TRIAGE_TONE } from './triageView';
import { ProposedVenue } from './ProposedVenue';

interface Props {
  id: string;
  prev: string | null;
  next: string | null;
  position: number | null;
  total: number;
  onNavigate: (id: string) => void;
  onClose: () => void;
  onAction: (id: string, action: ReviewAction) => void;
  isActing: boolean;
}

/**
 * Painel de revisão numa só página: o essencial, as restrições, os custos, a
 * disponibilidade, a elegibilidade e as acções, sem sair da fila.
 * Atalhos: ← / → (anterior / seguinte), Esc (fechar). As acções continuam a
 * ser as da página de detalhe (mesmas guardas no servidor).
 */
export function ActivityReviewPanel({ id, prev, next, position, total, onNavigate, onClose, onAction, isActing }: Props) {
  const { data: a, isLoading, error } = useQuery({ queryKey: ['activity', id], queryFn: () => ActivityService.get(id) });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft' && prev) onNavigate(prev);
      else if (e.key === 'ArrowRight' && next) onNavigate(next);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [prev, next, onNavigate, onClose]);

  const sched = scheduleLines(a?.occurrences);
  const tab = a?.triage && a.triage.group !== 'decided' ? TRIAGE_TABS.find(t => t.value === a.triage!.group) : undefined;

  return (
    <aside
      role="dialog" aria-label="Revisão da actividade" data-testid="review-panel"
      className="fixed inset-y-0 right-0 z-40 w-full max-w-3xl bg-gray-50 border-l border-gray-200 shadow-2xl flex flex-col"
    >
      {/* Barra: navegação e fecho */}
      <div className="flex items-center justify-between gap-2 px-5 py-3 bg-white border-b border-gray-200">
        <div className="flex items-center gap-1">
          <button disabled={!prev} onClick={() => prev && onNavigate(prev)} title="Anterior (←)"
            className="p-1.5 rounded hover:bg-gray-100 disabled:opacity-30"><ChevronLeft size={16} /></button>
          <button disabled={!next} onClick={() => next && onNavigate(next)} title="Seguinte (→)"
            className="p-1.5 rounded hover:bg-gray-100 disabled:opacity-30"><ChevronRight size={16} /></button>
          {position && <span className="text-xs text-gray-400 ml-1">{position} de {total} nesta página</span>}
        </div>
        <div className="flex items-center gap-3">
          <Link to={`/activities/${id}`} className="text-xs text-vivere-teal hover:underline">Página completa</Link>
          <button onClick={onClose} title="Fechar (Esc)" className="p-1.5 rounded hover:bg-gray-100"><X size={16} /></button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-5 space-y-4">
        {isLoading && <><Skeleton className="h-8 w-2/3" /><Skeleton className="h-40" /><Skeleton className="h-40" /></>}
        {error && <p className="text-sm text-red-700">Não foi possível carregar a actividade.</p>}
        {a && (
          <>
            {/* Cabeçalho */}
            <div className="space-y-2">
              <h2 className="text-xl font-bold text-vivere-dark">{a.title ?? 'Actividade sem título'}</h2>
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge status={a.proposal_status} />
                <EligibilityBadge eligibility={a.eligibility} />
                {a.source_key && <SourceBadge sourceKey={a.source_key} />}
                <AudienceRestrictionBadge restriction={a.audience_restriction} />
              </div>
              {a.description && <p className="text-sm text-gray-600 leading-relaxed line-clamp-5">{a.description}</p>}
            </div>

            {/* Triagem: o que falta, à vista */}
            {a.triage && a.triage.group !== 'decided' && (
              <div className="rounded-lg border border-gray-200 bg-white px-4 py-3 space-y-2" data-testid="triage-box">
                <div className="flex items-center gap-2">
                  <Badge variant={TRIAGE_TONE[a.triage.group]}>{tab?.label}</Badge>
                  <span className="text-xs text-gray-500">Sugestão da triagem; não é aprovação.</span>
                </div>
                {a.triage.reasons.length > 0 && (
                  <ul className="text-sm text-amber-800 space-y-0.5">
                    {a.triage.reasons.map((r, i) => <li key={i} className="flex gap-1.5"><AlertTriangle size={13} className="mt-0.5 shrink-0" />{r}</li>)}
                  </ul>
                )}
                {a.triage.checks.length > 0 && (
                  <ul className="text-sm text-gray-700 space-y-0.5">
                    {a.triage.checks.map((c, i) => <li key={i} className="flex gap-1.5"><CheckCircle2 size={13} className="mt-0.5 shrink-0 text-gray-400" />A verificar: {c}</li>)}
                  </ul>
                )}
              </div>
            )}

            {/* Essencial: quando, onde, fonte */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="rounded-lg border border-gray-200 bg-white px-4 py-3">
                <p className="text-xs text-gray-400 mb-1 flex items-center gap-1"><Calendar size={12} /> Quando</p>
                {a.recurrence_text_hint && <p className="text-sm text-gray-700">{a.recurrence_text_hint}</p>}
                {sched.lines.length > 0 && (
                  <ul className="text-sm text-gray-700">{sched.lines.map((l, i) => <li key={i}>{l}</li>)}{sched.more > 0 && <li className="text-xs text-gray-400">+{sched.more} datas</li>}</ul>
                )}
                {!a.recurrence_text_hint && sched.lines.length === 0 && <p className="text-sm text-amber-700">Sem horário na fonte</p>}
              </div>
              <div className="rounded-lg border border-gray-200 bg-white px-4 py-3">
                <p className="text-xs text-gray-400 mb-1 flex items-center gap-1"><MapPin size={12} /> Onde</p>
                <p className="text-sm text-gray-700">{a.venue_mention_raw_text ?? <span className="text-amber-700">Sem local na fonte</span>}</p>
                <div className="mt-1"><VenueResolutionBadge status={a.venue_resolution_status} /></div>
                {a.triage?.proposed_venue && <ProposedVenue venue={a.triage.proposed_venue} />}
              </div>
              <div className="rounded-lg border border-gray-200 bg-white px-4 py-3">
                <p className="text-xs text-gray-400 mb-1">Fonte</p>
                {a.external_url
                  ? <a href={a.external_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm text-vivere-teal hover:underline break-all"><ExternalLink size={12} /> Publicação original</a>
                  : <p className="text-sm text-gray-400">Sem ligação</p>}
              </div>
            </div>

            {/* Decisão humana (mesmas guardas do servidor) */}
            <div className="rounded-lg border border-gray-200 bg-white px-4 py-3 flex items-center justify-between gap-3">
              <p className="text-sm font-semibold text-gray-700">Decisão</p>
              <ReviewActions status={a.proposal_status} onAction={(action) => onAction(a.id, action)} isLoading={isActing} eligibility={a.eligibility} />
            </div>

            {/* Elegibilidade, restrições, custos e disponibilidade (auditoria) */}
            <EligibilityPanel activity={a} />
            {/* Confirmação 60+ fundamentada (revisão humana, append-only) */}
            <EligibilityReviewSection activity={a} />
          </>
        )}
      </div>
    </aside>
  );
}
