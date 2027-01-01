/** Why a widget, a scene or the places of alerts were not stored, as its route answers it. */
export interface StoreFailure {
  ok: false;
  error: string;
  status: number;
  fields?: Array<{ field: string; code: string }>;
  /** Of the record as it is now, for a conflict. */
  revision?: number;
  /** The same; for a rule that comes with a scene, its id in the request. */
  record_id?: string;
  /** Which record of the request it is about, if that names several; `kind` if they are of several kinds. */
  id?: number;
  kind?: "alert" | "widget" | "topfi" | "rule";
  /** What of a widget somebody else changed, for a conflict about its content. */
  part?: "content" | "address";
}

export interface ExpectedIdentity { expected_revision: unknown; expected_record_id: unknown }

/** The same order and codes as for rules and alerts. */
export function identityConflict({ revision, record_id }: { revision: number; record_id: string },
  expected: ExpectedIdentity): StoreFailure | null {
  const wanted = expected.expected_revision;
  if (!Number.isSafeInteger(wanted) || (wanted as number) < 0) return failure("invalid_expected_revision", 400);
  if (wanted !== revision) return { ...failure("revision_conflict", 409), revision };
  return expected.expected_record_id === record_id ? null : { ...failure("record_identity_conflict", 409), revision, record_id };
}

export function failure(error: string, status: number): StoreFailure {
  return { ok: false, error, status };
}

export function invalid(fields: Array<{ field: string; code: string }>): StoreFailure {
  return { ...failure("validation_failed", 400), fields };
}
