import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useOutletContext, useNavigate } from 'react-router-dom';
import { Calendar } from 'lucide-react';
import { ActivityService } from '@/services/ActivityService';
import { StatusBadge, VenueResolutionBadge, SourceBadge } from '@/components/shared/StatusBadge';
import { ReviewActions } from '@/components/shared/ReviewActions';
import { DataTable, type ColumnDef } from '@/components/ui/DataTable';
import { FilterBar, type FilterDef, type FilterValues } from '@/components/ui/FilterBar';
import { PageHeader } from '@/components/ui/Cards';
import { BulkActions } from '@/components/ui/BulkActions';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Pagination } from '@/components/shared/Pagination';
import { QueryErrorBanner } from '@/components/shared/QueryErrorBanner';
import { useUrlFilters } from '@/hooks/useUrlFilters';
import { clampPage } from '@/hooks/urlFilterParams';
import { AudienceRestrictionBadge, EligibilityBadge, EligibilityNotice } from '@/components/eligibility/EligibilityPanel';
import { FILTER_OPTIONS, parseFilterParam } from '@/components/eligibility/eligibilityView';
import { useDebounce } from '@/hooks/useDebounce';
import { Badge } from '@/components/ui/index';
import { ActivityReviewPanel } from '@/components/triage/ActivityReviewPanel';
import { BatchEligibilityReviewDialog } from '@/components/eligibility/BatchEligibilityReviewDialog';
import { MAX_BATCH_REVIEW } from '@/components/eligibility/batchReviewView';
import { neighbours, parseTriageParam, triageSummary, TRIAGE_TABS, TRIAGE_TONE } from '@/components/triage/triageView';
import { useReviewMutation } from '@/hooks/useReviewMutation';
import type { AppOutletContext } from '@/types/shell';
import type { ProposalStatus } from '@/types/review';
import type { ActivityStagingItem } from '@/types/activity';

const FILTER_DEFS: FilterDef[] = [
  { key: 'search', label: 'Título', type: 'search', placeholder: 'Pesquisar por título...', width: 'w-60' },
  {
    key: 'venue_resolution',
    label: 'Resolução de venue',
    type: 'select',
    width: 'w-44',
    options: [
      { value: 'unresolved',   label: '○ Não resolvido' },
      { value: 'matched',      label: '✓ Resolvido' },
      { value: 'ambiguous',    label: '⚠ Ambíguo' },
      { value: 'proposed_new', label: '+ Novo proposto' },
    ],
  },
];

const STATUS_TABS: { value: ProposalStatus; label: string }[] = [
  { value: 'pending_review', label: 'Pendentes' },
  { value: 'approved',       label: 'Aprovadas' },
  { value: 'rejected',       label: 'Rejeitadas' },
  { value: 'promoted',       label: 'Promovidas' },
];

export function ActivitiesPage() {
  const { productKey } = useOutletContext<AppOutletContext>();
  const navigate = useNavigate();

  const { filters, setFilter, setFilters, clearFilters, page, setPage } = useUrlFilters({
    status:           'pending_review',
    search:           undefined as string | undefined,
    venue_resolution: undefined as string | undefined,
    eligibility:      undefined as string | undefined,
    triage:           undefined as string | undefined,
    open:             undefined as string | undefined,
    pageSize:         '20',
    sort:             'created_at',
    order:            'desc',
  }, { resetPageOn: productKey });

  // Issue #62: o filtro 60+ só existe para produtos auditados → limpar ao trocar de produto.
  const lastProduct = useRef(productKey);
  useEffect(() => {
    if (lastProduct.current === productKey) return;
    lastProduct.current = productKey;
    if (filters.eligibility || filters.triage || filters.open) setFilters({ eligibility: undefined, triage: undefined, open: undefined });
  }, [productKey, filters.eligibility, filters.triage, filters.open, setFilters]);
  const eligibilityFilter = parseFilterParam(filters.eligibility);

  const status   = (filters.status ?? 'pending_review') as ProposalStatus;
  // Triagem: só na fila pending_review (os outros estados já foram decididos).
  const triageGroup = status === 'pending_review' ? parseTriageParam(filters.triage) : undefined;
  const pageSize = Number(filters.pageSize ?? 20);
  const search   = useDebounce(filters.search, 400);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchOpen, setBatchOpen] = useState(false);

  const review = useReviewMutation({
    approve: ActivityService.approve,
    reject:  ActivityService.reject,
    promote: ActivityService.promote,
    invalidateKeys: [['activities'], ['stats']],
    labels: {
      approve: 'Actividade aprovada',
      reject:  'Actividade rejeitada',
      promote: 'Actividade promovida',
    },
  });

  const { data, isLoading, error } = useQuery({
    queryKey: ['activities', productKey, status, page, pageSize, search, filters.venue_resolution, eligibilityFilter, triageGroup, filters.sort, filters.order],
    queryFn: () => ActivityService.list({
      status, product_key: productKey, page, pageSize,
      search:           search || undefined,
      venue_resolution: filters.venue_resolution || undefined,
      eligibility:      eligibilityFilter,
      // with_triage é ignorado fora de produtos auditados (sem triagem nem contagens).
      ...(triageGroup ? { triage: triageGroup } : {}),
      ...(status === 'pending_review' ? { with_triage: '1' as const } : {}),
      sort:             filters.sort,
      order:            filters.order as 'asc' | 'desc',
    }),
  });

  // Produto com auditoria 60+: a API devolve o bloco eligibility (null = sem auditoria).
  const audited = !!eligibilityFilter || !!triageGroup || (data?.items.some(i => i.eligibility != null) ?? false);
  const counts = data?.triage_counts;
  // Revisão 60+ em lote: só com as seleccionadas visíveis nesta página (o revisor vê o que vai rever).
  const selectedItems = data?.items.filter(i => selectedIds.has(i.id)) ?? [];
  const canBatchReview = audited && status === 'pending_review' && selectedItems.length > 0 && selectedItems.length <= MAX_BATCH_REVIEW;

  // Painel de revisão (?open=<id>): anterior/seguinte dentro da página actual.
  const ids = data?.items.map(i => i.id) ?? [];
  // Depois de aprovar/rejeitar, a actividade sai da fila: mantém os últimos vizinhos para continuar com →.
  const lastNav = useRef<{ id?: string; prev: string | null; next: string | null }>({ prev: null, next: null });
  const found = neighbours(ids, filters.open);
  if (found.position !== null) lastNav.current = { id: filters.open, prev: found.prev, next: found.next };
  const nav = found.position !== null || lastNav.current.id !== filters.open ? found : { ...lastNav.current, position: null };
  const openPanel = useCallback((id: string) => setFilters({ open: id, page: String(page) }), [setFilters, page]);
  const closePanel = useCallback(() => setFilters({ open: undefined, page: String(page) }), [setFilters, page]);
  const filterDefs: FilterDef[] = audited
    ? [...FILTER_DEFS, { key: 'eligibility', label: 'Elegibilidade 60+', type: 'select', width: 'w-52', options: FILTER_OPTIONS }]
    : FILTER_DEFS;

  // ?page fora do intervalo (URL antigo, troca de filtro) → página válida.
  useEffect(() => {
    if (!data) return;
    const fixed = clampPage(page, data.totalPages);
    if (fixed !== null) setPage(fixed);
  }, [data, page, setPage]);

  const columns: ColumnDef<ActivityStagingItem>[] = [
    {
      key: 'title', header: 'Título', sortable: true,
      render: (row) => (
        <div>
          <p className="font-medium text-vivere-dark truncate max-w-[220px]">
            {row.title ?? <span className="text-gray-400 italic text-xs">sem título</span>}
          </p>
          <AudienceRestrictionBadge restriction={row.audience_restriction} />
        </div>
      ),
    },
    ...(audited ? [{
      key: 'eligibility', header: '60+',
      render: (row: ActivityStagingItem) => <EligibilityBadge eligibility={row.eligibility} />,
    }] : []),
    ...(counts ? [{
      key: 'triage', header: 'Triagem',
      render: (row: ActivityStagingItem) => {
        const s = triageSummary(row.triage);
        if (!row.triage || row.triage.group === 'decided') return null;
        return (
          <div className="max-w-[220px]">
            <Badge variant={TRIAGE_TONE[row.triage.group]}>{TRIAGE_TABS.find(t => t.value === row.triage!.group)!.label}</Badge>
            {s && <p className="text-xs text-gray-500 mt-0.5 truncate" title={[...row.triage.reasons, ...row.triage.checks].join(' · ')}>{s}</p>}
          </div>
        );
      },
    }] : []),
    {
      key: 'venue_mention', header: 'Venue',
      render: (row) => (
        <span className="text-gray-500 text-xs truncate max-w-[130px] block">
          {row.venue_mention_raw_text ?? '—'}
        </span>
      ),
    },
    {
      key: 'venue_resolution_status', header: 'Resolução',
      render: (row) => <VenueResolutionBadge status={row.venue_resolution_status} />,
    },
    {
      key: 'source_key', header: 'Fonte',
      render: (row) => row.source_key ? <SourceBadge sourceKey={row.source_key} /> : null,
    },
    {
      key: 'proposal_status', header: 'Status',
      render: (row) => <StatusBadge status={row.proposal_status} />,
    },
    {
      key: 'created_at', header: 'Colectado', sortable: true,
      render: (row) => (
        <span className="text-gray-400 text-xs whitespace-nowrap">
          {new Date(row.created_at).toLocaleDateString('pt-BR')}
        </span>
      ),
    },
    {
      key: 'actions', header: 'Acções',
      render: (row) => (
        <ReviewActions
          status={row.proposal_status}
          onAction={(action) => review.mutate(row.id, action)}
          isLoading={review.isLoading(row.id)}
          eligibility={row.eligibility}
          compact
        />
      ),
    },
  ];

  const filterValues: FilterValues = {
    search:           filters.search,
    venue_resolution: filters.venue_resolution,
    eligibility:      filters.eligibility,
  };

  return (
    <div className="p-8 space-y-5">
      <PageHeader
        title="Actividades"
        subtitle={data ? `${data.totalItems} registos · ${productKey}` : productKey}
        badge={
          <div className="flex gap-1 bg-gray-100 rounded-lg p-1 ml-2">
            {STATUS_TABS.map(opt => (
              <button key={opt.value}
                onClick={() => { setFilter('status', opt.value); setPage(1); }}
                className={`px-3 py-1 text-xs rounded-md transition-colors ${
                  status === opt.value ? 'bg-white text-vivere-dark shadow-sm font-semibold' : 'text-gray-500 hover:text-gray-700'
                }`}>
                {opt.label}
              </button>
            ))}
          </div>
        }
        actions={
          <div className="flex items-center gap-2 text-sm text-gray-400">
            <Calendar size={13} />
            <span>{data?.totalItems ?? '—'} actividades</span>
          </div>
        }
      />

      {audited && <EligibilityNotice />}

      {/* Triagem da fila: só sugestão, a decisão é sempre humana */}
      {status === 'pending_review' && counts && (
        <div className="flex flex-wrap items-center gap-2" data-testid="triage-tabs">
          <button onClick={() => setFilters({ triage: undefined, open: undefined })}
            className={`px-3 py-1.5 text-xs rounded-md border ${!triageGroup ? 'bg-vivere-dark text-white border-vivere-dark' : 'bg-white text-gray-600 border-gray-200 hover:border-gray-300'}`}>
            Todas ({counts.ready + counts.attention + counts.not_eligible})
          </button>
          {TRIAGE_TABS.map(t => (
            <button key={t.value} title={t.hint} onClick={() => setFilters({ triage: t.value, open: undefined })}
              className={`px-3 py-1.5 text-xs rounded-md border ${triageGroup === t.value ? 'bg-vivere-dark text-white border-vivere-dark' : 'bg-white text-gray-600 border-gray-200 hover:border-gray-300'}`}>
              {t.label} ({counts[t.value]})
            </button>
          ))}
          {triageGroup && <span className="text-xs text-gray-500">{TRIAGE_TABS.find(t => t.value === triageGroup)!.hint}</span>}
          {triageGroup === 'not_eligible' && (
            <button onClick={() => setFilters({ status: 'rejected', triage: undefined, open: undefined })} className="text-xs text-vivere-teal hover:underline">
              Ver rejeitadas por revisão humana
            </button>
          )}
        </div>
      )}

      <FilterBar
        filters={filterDefs}
        values={filterValues}
        onChange={(key, val) => setFilter(key as keyof typeof filters, val)}
        onClearAll={clearFilters}
      />

      <BulkActions
        selectedCount={selectedIds.size}
        totalCount={data?.totalItems ?? 0}
        onSelectAll={() => setSelectedIds(new Set(data?.items.map(a => a.id) ?? []))}
        onClearSelection={() => setSelectedIds(new Set())}
        batchEnabled={false}
        extraActions={canBatchReview ? (
          <button onClick={() => setBatchOpen(true)} data-testid="batch-review-button"
            className="px-3 py-1 bg-vivere-teal hover:opacity-90 rounded text-xs font-medium transition-colors">
            Rever 60+ em lote ({selectedItems.length})
          </button>
        ) : undefined}
      />

      {batchOpen && selectedItems.length > 0 && (
        <BatchEligibilityReviewDialog
          items={selectedItems}
          onClose={() => setBatchOpen(false)}
          onDone={() => { setBatchOpen(false); setSelectedIds(new Set()); }}
        />
      )}

      <QueryErrorBanner error={error} />

      <DataTable
        columns={columns}
        data={data?.items ?? []}
        keyExtractor={row => row.id}
        isLoading={isLoading}
        skeletonRows={pageSize}
        emptyTitle="Nenhuma actividade encontrada"
        emptyMessage={search ? `Sem resultados para "${search}"` : 'Sem actividades neste estado'}
        selectable
        selectedIds={selectedIds}
        onSelectionChange={setSelectedIds}
        sortKey={filters.sort}
        sortOrder={filters.order as 'asc' | 'desc'}
        onSort={(key, order) => setFilters({ sort: key, order })}
        onRowClick={(row) => (counts ? openPanel(row.id) : navigate(`/activities/${row.id}`))}
      />

      {data && data.totalPages > 1 && (
        <Pagination
          page={data.page} pageSize={data.pageSize}
          totalItems={data.totalItems} totalPages={data.totalPages}
          onPage={setPage}
          onPageSize={(s) => { setFilter('pageSize', String(s)); setPage(1); }}
        />
      )}

      {filters.open && (
        <ActivityReviewPanel
          id={filters.open}
          prev={nav.prev} next={nav.next} position={nav.position} total={ids.length}
          onNavigate={openPanel}
          onClose={closePanel}
          onAction={(id, action) => review.mutate(id, action)}
          isActing={review.isLoading(filters.open)}
        />
      )}

      <ConfirmDialog
        open={review.confirmState.open}
        title="Promover actividade"
        message="Tem a certeza que quer promover esta actividade para produção?"
        confirmLabel="Promover"
        variant="success"
        isLoading={review.isPending}
        onConfirm={review.confirmPromote}
        onCancel={review.cancelConfirm}
      />
    </div>
  );
}
