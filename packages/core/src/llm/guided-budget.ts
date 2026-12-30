import { AsyncLocalStorage } from "node:async_hooks";

export interface GuidedBudget {
  readonly limit: number;
  used: number;
}

const activeBudget = new AsyncLocalStorage<GuidedBudget>();

export function withGuidedBudget<T>(budget: GuidedBudget, run: () => Promise<T>): Promise<T> {
  return activeBudget.run(budget, run);
}

export function chargeGuidedRequest(): void {
  const budget = activeBudget.getStore();
  if (!budget) return;
  if (budget.used >= budget.limit) {
    throw new Error("已达到本次模型请求上限。已保存的章节仍可查看。可调整上限后继续。");
  }
  budget.used += 1;
}
