/**
 * Cliente Supabase FALSO em memória, só para testes isolados (sem rede).
 * Cobre a cadeia usada pelos repositórios de publicação:
 * schema/from/select/insert/update + eq/neq/in/is/not/or/order/limit/single/maybeSingle.
 * `select` com alias `a:b` devolve a coluna b com o nome a. Filtros `or()` só
 * suportam a forma `col.is.null,col.neq.valor`.
 */
type Row = Record<string, unknown>;
type Filter = (r: Row) => boolean;

export class MemoryDb {
  readonly tables = new Map<string, Row[]>();
  readonly writes: Array<{ table: string; op: 'insert' | 'update'; values: Row }> = [];
  private seq = 0;

  constructor(readonly name: string) {}

  rows(table: string): Row[] {
    if (!this.tables.has(table)) this.tables.set(table, []);
    return this.tables.get(table)!;
  }

  nextId(): string { return `${this.name}-${++this.seq}`; }

  client(): unknown {
    const from = (schema: string) => (table: string) => new Query(this, `${schema}.${table}`);
    return { from: from('public'), schema: (s: string) => ({ from: from(s) }) };
  }
}

class Query implements PromiseLike<{ data: unknown; error: null }> {
  private filters: Filter[] = [];
  private op: 'select' | 'insert' | 'update' = 'select';
  private values: Row = {};
  private aliases: Array<[string, string]> = [];
  private mode: 'many' | 'single' | 'maybe' = 'many';
  private max = Infinity;

  constructor(private readonly db: MemoryDb, private readonly table: string) {}

  select(cols = '*'): this {
    if (this.op === 'select') this.aliases = [...cols.matchAll(/(\w+):(\w+)/g)].map((m) => [m[1]!, m[2]!]);
    return this;
  }
  insert(values: Row): this { this.op = 'insert'; this.values = values; return this; }
  update(values: Row): this { this.op = 'update'; this.values = values; return this; }
  eq(c: string, v: unknown): this { this.filters.push((r) => r[c] === v); return this; }
  neq(c: string, v: unknown): this { this.filters.push((r) => r[c] !== v); return this; }
  in(c: string, vs: unknown[]): this { this.filters.push((r) => vs.includes(r[c])); return this; }
  is(c: string, v: null): this { this.filters.push((r) => (r[c] ?? null) === v); return this; }
  not(c: string, _op: 'is', v: null): this { this.filters.push((r) => (r[c] ?? null) !== v); return this; }
  or(expr: string): this {
    const m = /^(\w+)\.is\.null,\1\.neq\.(\w+)$/.exec(expr);
    if (!m) throw new Error(`or() não suportado no fake: ${expr}`);
    this.filters.push((r) => (r[m[1]!] ?? null) === null || r[m[1]!] !== m[2]);
    return this;
  }
  order(): this { return this; }
  limit(n: number): this { this.max = n; return this; }
  single(): this { this.mode = 'single'; return this; }
  maybeSingle(): this { this.mode = 'maybe'; return this; }

  then<T1 = { data: unknown; error: null }, T2 = never>(ok?: ((v: { data: unknown; error: null }) => T1 | PromiseLike<T1>) | null, ko?: ((e: unknown) => T2 | PromiseLike<T2>) | null): PromiseLike<T1 | T2> {
    return Promise.resolve().then(() => this.run()).then(ok, ko);
  }

  private run(): { data: unknown; error: null } {
    const rows = this.db.rows(this.table);
    if (this.op === 'insert') {
      const row = { id: this.db.nextId(), ...this.values };
      rows.push(row);
      this.db.writes.push({ table: this.table, op: 'insert', values: this.values });
      return { data: { id: row['id'] }, error: null };
    }
    const hit = rows.filter((r) => this.filters.every((f) => f(r)));
    if (this.op === 'update') {
      for (const r of hit) Object.assign(r, this.values);
      this.db.writes.push({ table: this.table, op: 'update', values: this.values });
      return { data: null, error: null };
    }
    const out = hit.slice(0, this.max).map((r) => {
      const o: Row = { ...r };
      for (const [alias, col] of this.aliases) o[alias] = r[col] ?? null;
      return o;
    });
    if (this.mode === 'single') return { data: out[0] ?? null, error: null };
    if (this.mode === 'maybe') return { data: out[0] ?? null, error: null };
    return { data: out, error: null };
  }
}
