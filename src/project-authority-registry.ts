export const PROJECT_AUTHORITY_REGISTRY_V1 = "GACM_PROJECT_AUTHORITY_REGISTRY_V1" as const;
export type ProjectAuthorityRecord = {
  projectId: string; repository: string; repositoryRole: "GACM_GOVERNANCE" | "GACM_APPLICATION" | "PROJECT";
  authorizedBranch: string; authorizedSha: string; localAuthoritativeCheckout: string; executionWorkspace: string;
  governanceRepository: string; stagingIdentity?: string; productionIdentity?: string;
  approvedProviders: Array<{ provider: string; credentialProvenanceRef: string }>;
  verificationContract: string; releaseContract: string; modelPolicy: { model: "gpt-5.6-luna"; reasoningEffort: "medium" };
  acceptedReleaseIdentity?: string;
};
export function validateProjectAuthorityRecord(record: ProjectAuthorityRecord): void {
  if (!record.projectId || !record.repository || !record.repositoryRole || !record.authorizedBranch ||
      !/^[a-f0-9]{40}$/i.test(record.authorizedSha) || !record.localAuthoritativeCheckout || !record.executionWorkspace ||
      !record.governanceRepository || !record.verificationContract || !record.releaseContract ||
      record.modelPolicy?.model !== "gpt-5.6-luna" || record.modelPolicy.reasoningEffort !== "medium" ||
      !Array.isArray(record.approvedProviders)) throw new Error("INVALID_PROJECT_AUTHORITY_RECORD");
  for (const provider of record.approvedProviders) if (!provider.provider || !provider.credentialProvenanceRef) throw new Error("INVALID_PROVIDER_PROVENANCE");
}
