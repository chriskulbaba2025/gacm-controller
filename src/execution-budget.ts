import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

export const EXECUTION_EXPENDITURE_POLICY = {
  schema: "GACM_EXECUTION_EXPENDITURE_POLICY_V1",
  preferredUsd: 0,
  targetUsd: 5,
  absoluteCumulativeCeilingUsd: 50
} as const;

export function assertAuthorizedExpenditure(ceilingUsd: number): void {
  if (!Number.isFinite(ceilingUsd) || ceilingUsd < 0 || ceilingUsd > EXECUTION_EXPENDITURE_POLICY.absoluteCumulativeCeilingUsd) {
    throw new Error("EXPENDITURE_CEILING_EXCEEDED");
  }
}

export async function writeExpenditureReceipt(proofDir: string, requestedCeilingUsd: number): Promise<string> {
  assertAuthorizedExpenditure(requestedCeilingUsd);
  await mkdir(proofDir, { recursive: true });
  const file = path.join(proofDir, "execution-expenditure-policy.json");
  await writeFile(file, JSON.stringify({
    ...EXECUTION_EXPENDITURE_POLICY,
    requestedCeilingUsd,
    actualExpenditureUsd: "UNAVAILABLE_UNTIL_PROVIDER_RECEIPT",
    dispatchAllowed: true,
    providerSubstitution: false,
    modelEscalation: false
  }, null, 2) + "\n", { flag: "wx" }).catch(async (error) => {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  });
  return file;
}
