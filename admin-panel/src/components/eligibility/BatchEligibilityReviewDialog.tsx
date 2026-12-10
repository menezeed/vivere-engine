/**
 * Revisão 60+ em lote: o revisor escreve UMA fundamentação e aplica-a às
 * actividades seleccionadas (ex.: grupos u3a com a mesma evidência da
 * organização). A API grava um registo de auditoria por actividade, em nome
 * de quem submete. Registar NÃO aprova nada.
 */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ClipboardCheck, X } from 'lucide-react';
import { useToast } from '@/components/ui/Toast';
import { ActivityService } from '@/services/ActivityService';
import { ApiError, describeApiError } from '@/api/client';
import type { ActivityStagingItem } from '@/types/activity';
import type { EligibilityReviewInput, EligibilityClass, EligibilityConfidence, EligibilityAvailability } from '@/types/eligibility';
import { CLASS_LABEL, CONFIDENCE_LABEL, AVAILABILITY_LABEL } from './eligibilityView';
import { batchFormDefaults, batchPayload, batchSelectionIssues, validateBatchForm } from './batchReviewView';

const inputCls = 'w-full rounded border border-gray-300 px-3 py-2 text-sm focus:border-vivere-teal focus:outline-none';

export function BatchEligibilityReviewDialog({ items, onClose, onDone }: {
  items: ActivityStagingItem[];
  onClose: () => void;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const { success, error } = useToast();
  const [form, setForm] = useState<EligibilityReviewInput>(() => batchFormDefaults(items));
  const [confirmed, setConfirmed] = useState(false);
  const [issues, setIssues] = useState<string[]>([]);
  const set = <K extends keyof EligibilityReviewInput>(k: K, v: EligibilityReviewInput[K]) => { setForm(f => ({ ...f, [k]: v })); setConfirmed(false); };
  const nullable = (v: string) => (v.trim() === '' ? null : v);
  const selection = batchSelectionIssues(items, form.evidence_url.trim() === '');

  const submit = useMutation({
    mutationFn: () => ActivityService.submitEligibilityReviewBatch(batchPayload(items.map(i => i.id), form)),
    onSuccess: (r) => {
      success(`Revisão registada em ${r.count} actividade(s) (não é aprovação)`);
      [['activities'], ['activity'], ['eligibility-reviews']].forEach(k => qc.invalidateQueries({ queryKey: k }));
      onDone();
    },
    onError: (err) => {
      const body = err instanceof ApiError ? (err.body as { issues?: string[]; inserted?: string[] } | null) : null;
      if (body?.issues?.length) setIssues(body.issues);
      if (body?.inserted) {
        setIssues([`Gravação interrompida: ${body.inserted.length} revisão(ões) ficaram gravadas. Recarregue a lista antes de repetir.`]);
        qc.invalidateQueries({ queryKey: ['activities'] });
      }
      error('Revisão em lote não registada', describeApiError(err));
    },
  });

  function onSubmit(ev: React.FormEvent) {
    ev.preventDefault();
    const local = [...selection, ...validateBatchForm(form)];
    if (!confirmed) local.push('Confirme que a evidência se aplica a todas as actividades seleccionadas.');
    setIssues(local);
    if (local.length === 0) submit.mutate();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-6" role="dialog" aria-modal="true" data-testid="batch-review-dialog">
      <form onSubmit={onSubmit} className="w-full max-w-2xl space-y-4 rounded-lg bg-white p-6 shadow-xl">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-lg font-semibold text-vivere-dark"><ClipboardCheck size={18} /> Revisão 60+ em lote ({items.length})</h2>
          <button type="button" onClick={onClose} aria-label="Fechar" className="text-gray-400 hover:text-gray-600"><X size={18} /></button>
        </div>
        <p className="text-xs text-gray-500">
          Uma fundamentação, aplicada a cada actividade seleccionada: fica um registo de auditoria por actividade, em seu nome.
          Registar não aprova. Para "60+ confirmado", a API continua a exigir a evidência e a data (máximo 180 dias).
        </p>
        <ul className="max-h-36 overflow-y-auto rounded border border-gray-200 bg-gray-50 p-2 text-xs text-gray-700" data-testid="batch-review-items">
          {items.map(i => <li key={i.id} className="truncate">{i.title ?? i.id}</li>)}
        </ul>
        <div className="grid grid-cols-2 gap-4">
          <label className="block text-xs font-medium text-gray-600">Classificação
            <select className={inputCls} value={form.classification} onChange={ev => set('classification', ev.target.value as EligibilityClass)}>
              {(Object.keys(CLASS_LABEL) as EligibilityClass[]).map(c => <option key={c} value={c}>{CLASS_LABEL[c].label}</option>)}
            </select>
          </label>
          <label className="block text-xs font-medium text-gray-600">Confiança
            <select className={inputCls} value={form.confidence} onChange={ev => set('confidence', ev.target.value as EligibilityConfidence)}>
              {(Object.keys(CONFIDENCE_LABEL) as EligibilityConfidence[]).map(c => <option key={c} value={c}>{CONFIDENCE_LABEL[c]}</option>)}
            </select>
          </label>
        </div>
        <label className="block text-xs font-medium text-gray-600">Evidência oficial (comum a todas)
          <textarea className={inputCls} rows={3} value={form.evidence_text} onChange={ev => set('evidence_text', ev.target.value)} />
        </label>
        <label className="block text-xs font-medium text-gray-600">URL da evidência
          <input className={inputCls} value={form.evidence_url} placeholder="vazio = a página da fonte de cada actividade" onChange={ev => set('evidence_url', ev.target.value)} />
        </label>
        <div className="grid grid-cols-3 gap-4">
          <label className="block text-xs font-medium text-gray-600">Adesão obrigatória
            <select className={inputCls} value={form.membership_required === null ? '' : String(form.membership_required)}
              onChange={ev => set('membership_required', ev.target.value === '' ? null : ev.target.value === 'true')}>
              <option value="">Não confirmado</option><option value="true">Sim</option><option value="false">Não</option>
            </select>
          </label>
          <label className="block text-xs font-medium text-gray-600">Disponibilidade
            <select className={inputCls} value={form.availability} onChange={ev => set('availability', ev.target.value as EligibilityAvailability)}>
              {(Object.keys(AVAILABILITY_LABEL) as EligibilityAvailability[]).map(a => <option key={a} value={a}>{AVAILABILITY_LABEL[a]}</option>)}
            </select>
          </label>
          <label className="block text-xs font-medium text-gray-600">Data de verificação
            <input type="date" className={inputCls} value={form.verified_at} onChange={ev => set('verified_at', ev.target.value)} />
          </label>
        </div>
        <label className="block text-xs font-medium text-gray-600">Notas (opcional)
          <textarea className={inputCls} rows={2} value={form.notes ?? ''} onChange={ev => set('notes', nullable(ev.target.value))} />
        </label>
        <label className="flex items-start gap-2 text-sm text-gray-700">
          <input type="checkbox" checked={confirmed} onChange={ev => setConfirmed(ev.target.checked)} className="mt-1" data-testid="batch-review-confirm" />
          <span>Verifiquei a evidência e confirmo que se aplica às <strong>{items.length}</strong> actividades seleccionadas.</span>
        </label>
        {issues.length > 0 && (
          <ul className="list-disc pl-5 text-sm text-red-700" data-testid="batch-review-issues">{issues.map((i, k) => <li key={k}>{i}</li>)}</ul>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded border border-gray-300 px-3 py-1.5 text-sm">Cancelar</button>
          <button type="submit" disabled={submit.isPending || !confirmed} className="rounded bg-vivere-teal px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50">
            {submit.isPending ? 'A registar…' : `Registar em ${items.length}`}
          </button>
        </div>
      </form>
    </div>
  );
}
