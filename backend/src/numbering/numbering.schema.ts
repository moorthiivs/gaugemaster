/** The tables of the numbering module. Safe to run more than once. */
export const NUMBERING_TABLES = [
  `CREATE TABLE IF NOT EXISTS "number_sequences" (
    "id" uuid NOT NULL DEFAULT gen_random_uuid(),
    "companyId" uuid NOT NULL,
    "kind" character varying NOT NULL,
    "periodKey" character varying NOT NULL,
    "lastNumber" integer NOT NULL,
    CONSTRAINT "PK_number_sequences" PRIMARY KEY ("id"),
    CONSTRAINT "UQ_number_sequences" UNIQUE ("companyId", "kind", "periodKey")
  )`,
  `CREATE TABLE IF NOT EXISTS "issued_numbers" (
    "id" uuid NOT NULL DEFAULT gen_random_uuid(),
    "companyId" uuid NOT NULL,
    "kind" character varying NOT NULL,
    "number" character varying NOT NULL,
    "issuedAt" TIMESTAMP NOT NULL DEFAULT now(),
    CONSTRAINT "PK_issued_numbers" PRIMARY KEY ("id"),
    CONSTRAINT "UQ_issued_numbers" UNIQUE ("companyId", "kind", "number")
  )`,
];
