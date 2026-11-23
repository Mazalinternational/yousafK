import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { todayGregorianDate } from '../../common/shamsi-calendar.js';
import {
  normalizeSalaryRevisions,
  salaryRevisionDateKey,
  type SalaryRevision,
} from './employee-salary.util.js';

type SqlClient = {
  $queryRaw: <T = unknown>(
    query: TemplateStringsArray | Prisma.Sql,
    ...values: unknown[]
  ) => Promise<T>;
  $executeRaw: (
    query: TemplateStringsArray | Prisma.Sql,
    ...values: unknown[]
  ) => Promise<number>;
};

export async function listSalaryRevisionsByEmployee(
  db: SqlClient,
  employeeIds: bigint[],
) {
  const revisionsByEmployee = new Map<string, SalaryRevision[]>();

  if (employeeIds.length === 0) {
    return revisionsByEmployee;
  }

  const rows = await db.$queryRaw<
    Array<{
      employeeId: string;
      monthlySalary: string;
      effectiveDate: Date | string;
    }>
  >(Prisma.sql`
    SELECT
      "employee_id"::text AS "employeeId",
      "monthly_salary"::text AS "monthlySalary",
      "effective_date" AS "effectiveDate"
    FROM "employee_salary_revisions"
    WHERE "employee_id" IN (${Prisma.join(employeeIds)})
    ORDER BY "employee_id" ASC, "effective_date" ASC, "id" ASC
  `);

  const grouped = new Map<
    string,
    Array<{ monthlySalary: string; effectiveDate: Date | string }>
  >();

  for (const row of rows) {
    const current = grouped.get(row.employeeId) ?? [];
    current.push({
      monthlySalary: row.monthlySalary,
      effectiveDate: row.effectiveDate,
    });
    grouped.set(row.employeeId, current);
  }

  for (const [employeeId, revisions] of grouped) {
    revisionsByEmployee.set(employeeId, normalizeSalaryRevisions(revisions));
  }

  return revisionsByEmployee;
}

export async function upsertSalaryRevision(
  db: SqlClient,
  employeeId: bigint,
  effectiveDate: string,
  monthlySalary: Prisma.Decimal,
) {
  const dateKey = salaryRevisionDateKey(effectiveDate);
  const updated = await db.$executeRaw(Prisma.sql`
    UPDATE "employee_salary_revisions"
    SET "monthly_salary" = ${monthlySalary}
    WHERE "employee_id" = ${employeeId}
      AND "effective_date" = ${dateKey}::date
  `);

  if (Number(updated) > 0) {
    return;
  }

  await db.$executeRaw(Prisma.sql`
    INSERT INTO "employee_salary_revisions" (
      "employee_id",
      "monthly_salary",
      "effective_date"
    )
    VALUES (
      ${employeeId},
      ${monthlySalary},
      ${dateKey}::date
    )
  `);
}

async function syncCurrentSalaryFromLatestRevision(
  db: SqlClient,
  employeeId: bigint,
) {
  await db.$executeRaw(Prisma.sql`
    UPDATE "employees"
    SET "monthly_salary" = latest."monthly_salary"
    FROM (
      SELECT "monthly_salary"
      FROM "employee_salary_revisions"
      WHERE "employee_id" = ${employeeId}
      ORDER BY "effective_date" DESC, "id" DESC
      LIMIT 1
    ) AS latest
    WHERE "employees"."id" = ${employeeId}
  `);
}

async function replaceSalaryRevisionTimeline(
  db: SqlClient,
  employeeId: bigint,
  revisions: Array<{ effectiveDate: string; monthlySalary: Prisma.Decimal }>,
) {
  await db.$executeRaw(Prisma.sql`
    DELETE FROM "employee_salary_revisions"
    WHERE "employee_id" = ${employeeId}
  `);

  for (const revision of revisions) {
    await upsertSalaryRevision(
      db,
      employeeId,
      revision.effectiveDate,
      revision.monthlySalary,
    );
  }

  await syncCurrentSalaryFromLatestRevision(db, employeeId);
}

/**
 * Keep salary history so a raise/cut starts on the chosen date.
 * Months/days before that date keep the previous rate.
 *
 * Important: replace the whole revision timeline for the change. Leaving
 * older "attempt" rows after the raise date used to override the new rate
 * (and sync current salary from the latest stale row), which made
 * Remaining Salary (Hire → Now) look like the new salary applied from hire.
 */
export async function syncEmployeeSalaryHistory(
  db: SqlClient,
  employeeId: bigint,
  params: {
    joinDate: string;
    previousJoinDate: string;
    storedSalary: Prisma.Decimal;
    newSalary: Prisma.Decimal;
    salaryEffectiveDate?: string | null;
    earlierMonthlySalary?: Prisma.Decimal | null;
  },
) {
  const joinDate = salaryRevisionDateKey(params.joinDate);
  const previousJoinDate = salaryRevisionDateKey(params.previousJoinDate);

  if (previousJoinDate !== joinDate) {
    await db.$executeRaw(Prisma.sql`
      UPDATE "employee_salary_revisions"
      SET "effective_date" = ${joinDate}::date
      WHERE "employee_id" = ${employeeId}
        AND "effective_date" = ${previousJoinDate}::date
        AND NOT EXISTS (
          SELECT 1
          FROM "employee_salary_revisions" existing
          WHERE existing."employee_id" = ${employeeId}
            AND existing."effective_date" = ${joinDate}::date
        )
    `);
  }

  const revisionsByEmployee = await listSalaryRevisionsByEmployee(db, [
    employeeId,
  ]);
  const revisions = revisionsByEmployee.get(String(employeeId)) ?? [];
  let nextSalary = params.newSalary;
  let earlier = params.earlierMonthlySalary ?? null;
  const salaryChanged = !nextSalary.equals(params.storedSalary);
  const joinRevision = revisions.find(
    (revision) => revision.effectiveDate === joinDate,
  );
  const joinAmount = joinRevision?.monthlySalary ?? params.storedSalary;

  // Footgun: user types the raised amount into "salary before this date" and
  // leaves Monthly salary unchanged. That used to store an inverted timeline
  // (new rate from hire, old rate from the chosen date) and inflate
  // Total Salary (Hire → Now). Detect and swap.
  if (
    !salaryChanged &&
    earlier != null &&
    earlier.greaterThan(nextSalary) &&
    earlier.greaterThan(params.storedSalary)
  ) {
    nextSalary = earlier;
    earlier = params.storedSalary;
  }

  const previousRate = earlier ?? params.storedSalary;
  const needsHistoryCorrection =
    earlier != null && !earlier.equals(joinAmount);

  if (!salaryChanged && !needsHistoryCorrection && nextSalary.equals(params.newSalary)) {
    if (revisions.length === 0) {
      await replaceSalaryRevisionTimeline(db, employeeId, [
        { effectiveDate: joinDate, monthlySalary: nextSalary },
      ]);
    }
    return;
  }

  const appliesFrom = salaryRevisionDateKey(
    params.salaryEffectiveDate || todayGregorianDate(),
  );

  if (appliesFrom < joinDate) {
    throw new BadRequestException(
      'salaryEffectiveDate cannot be before the hire date',
    );
  }

  // Raise/cut from hire day: only one rate exists.
  if (appliesFrom === joinDate) {
    await replaceSalaryRevisionTimeline(db, employeeId, [
      { effectiveDate: joinDate, monthlySalary: nextSalary },
    ]);
    return;
  }

  // Two-point timeline: earlier rate from hire, new rate from appliesFrom.
  // Drop every other revision so later stale rows cannot undo the raise.
  await replaceSalaryRevisionTimeline(db, employeeId, [
    { effectiveDate: joinDate, monthlySalary: previousRate },
    { effectiveDate: appliesFrom, monthlySalary: nextSalary },
  ]);
}
