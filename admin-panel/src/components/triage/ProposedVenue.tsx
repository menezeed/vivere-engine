import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { VenueService } from '@/services/VenueService';
import { Badge } from '@/components/ui/index';
import type { Triage } from './triageView';

/**
 * Venue proposto pela pré-visualização (associação segura). Se o venue ainda
 * estiver por aprovar, permite a aprovação HUMANA do venue sem sair do painel:
 * dois cliques (aprovar → confirmar), o mesmo endpoint e as mesmas guardas da
 * página de venues. Nada é aprovado automaticamente; a associação da actividade
 * ao venue continua a ser um passo separado (pré-visualização / --apply).
 */
export function ProposedVenue({ venue }: { venue: NonNullable<Triage['proposed_venue']> }) {
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const approve = useMutation({
    mutationFn: () => VenueService.approve(venue.id),
    onSuccess: () => {
      setConfirming(false);
      for (const key of [['activity'], ['activities'], ['venues'], ['venue', venue.id], ['stats']]) void qc.invalidateQueries({ queryKey: key });
    },
  });
  const approved = !venue.needs_approval || approve.isSuccess;

  return (
    <div className="mt-2 rounded border border-gray-200 bg-gray-50 px-3 py-2 text-sm" data-testid="proposed-venue">
      <p className="text-xs text-gray-400">Venue proposto (associação segura, ainda por gravar)</p>
      <div className="flex flex-wrap items-center gap-2 mt-0.5">
        <Link to={`/venues/${venue.id}`} className="font-medium text-vivere-teal hover:underline">{venue.name}</Link>
        <Badge variant={approved ? 'green' : 'yellow'}>{approved ? 'venue aprovado' : 'venue por aprovar'}</Badge>
      </div>
      {!approved && !confirming && (
        <button onClick={() => setConfirming(true)} className="mt-2 px-2.5 py-1 text-xs rounded bg-vivere-teal text-white hover:opacity-90">
          Aprovar venue
        </button>
      )}
      {!approved && confirming && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-xs text-gray-600">Aprovar o venue “{venue.name}”? Não aprova a actividade.</span>
          <button disabled={approve.isPending} onClick={() => approve.mutate()} className="px-2.5 py-1 text-xs rounded bg-green-600 text-white disabled:opacity-50">
            Confirmar aprovação
          </button>
          <button disabled={approve.isPending} onClick={() => setConfirming(false)} className="px-2.5 py-1 text-xs rounded border border-gray-300">Cancelar</button>
        </div>
      )}
      {approve.isError && <p className="mt-1 text-xs text-red-700">Não foi possível aprovar o venue (permissão ou estado mudou).</p>}
    </div>
  );
}
