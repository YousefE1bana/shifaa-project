// The adapter supplies an outermost transaction and the existing T009 lock.
export class AuthorityWriterTransactions<Tx extends object> {
  private readonly retained = new WeakSet<Tx>();
  private readonly beginFresh: <Result>(work: (sql: Tx) => Promise<Result>) => Promise<Result>;
  private readonly retainExclusive: (sql: Tx) => Promise<unknown>;

  constructor(
    beginFresh: <Result>(work: (sql: Tx) => Promise<Result>) => Promise<Result>,
    retainExclusive: (sql: Tx) => Promise<unknown>,
  ) {
    this.beginFresh = beginFresh;
    this.retainExclusive = retainExclusive;
  }

  run<Result>(work: (sql: Tx) => Promise<Result>): Promise<Result> {
    return this.beginFresh(async (sql) => {
      await this.retainExclusive(sql);
      this.retained.add(sql);
      try {
        return await work(sql);
      } finally {
        this.retained.delete(sql);
      }
    });
  }

  requireRetained(sql: Tx): void {
    if (!this.retained.has(sql)) {
      throw new Error('F012 authority writer requires the retained outer transaction');
    }
  }
}
