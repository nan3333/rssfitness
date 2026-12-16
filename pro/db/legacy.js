// A baseline skips 0001. Compare the live catalog to 0001 in a clean,
// ephemeral PostgreSQL instance before recording that migration as applied.
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

async function catalog(db, tables) {
  const result = await db.query(
    `
    WITH t AS (
      SELECT * FROM pg_class WHERE relnamespace='public'::regnamespace
        AND relname=ANY($1::text[]) AND relkind='r'
    )
    SELECT 'table '||relname AS key, concat_ws('|',relrowsecurity,relforcerowsecurity) AS definition FROM t
    UNION ALL SELECT 'column '||t.relname||'.'||a.attname,
      concat_ws('|',format_type(a.atttypid,a.atttypmod),a.attnotnull,a.attgenerated,a.attidentity,pg_get_expr(d.adbin,d.adrelid))
      FROM t JOIN pg_attribute a ON a.attrelid=t.oid
      LEFT JOIN pg_attrdef d ON d.adrelid=t.oid AND d.adnum=a.attnum
      WHERE a.attnum>0 AND NOT a.attisdropped
    UNION ALL SELECT 'constraint '||t.relname||'.'||c.conname,pg_get_constraintdef(c.oid)
      FROM t JOIN pg_constraint c ON c.conrelid=t.oid WHERE c.contype IN ('p','f','c','u','x')
    UNION ALL SELECT 'index '||indexname,indexdef FROM pg_indexes
      WHERE schemaname='public' AND tablename=ANY($1::text[])
    UNION ALL SELECT 'policy '||tablename||'.'||policyname,concat_ws('|',permissive,roles,cmd,qual,with_check)
      FROM pg_policies WHERE schemaname='public' AND tablename=ANY($1::text[])
    UNION ALL SELECT 'trigger '||g.tgname,pg_get_triggerdef(g.oid)||g.tgenabled::text
      FROM t JOIN pg_trigger g ON g.tgrelid=t.oid WHERE NOT g.tgisinternal
    UNION ALL SELECT 'function '||proname,pg_get_functiondef(oid)
      FROM pg_proc WHERE pronamespace='public'::regnamespace
      AND proname IN ('maintain_public_feed_active_count','prune_public_feed_entries')
  `,
    [tables],
  );
  return new Map(
    result.rows.map(({ key, definition }) => [
      key,
      definition.replaceAll("\r", "").trim(),
    ]),
  );
}

export async function legacyDrift(db, initial) {
  const reference = new PGlite({ extensions: { pgcrypto } });
  try {
    await reference.exec(initial);
    const tables = (
      await reference.query(
        "SELECT tablename FROM pg_tables WHERE schemaname='public'",
      )
    ).rows.map((r) => r.tablename);
    const expected = await catalog(reference, tables);
    const actual = await catalog(db, tables);
    const differences = [
      ...new Set([...expected.keys(), ...actual.keys()]),
    ].filter((key) => expected.get(key) !== actual.get(key));
    const owners = await db.query(
      `SELECT count(*) AS mismatch FROM pg_class
      WHERE relnamespace='public'::regnamespace AND relname=ANY($1::text[])
        AND relowner <> current_user::regrole`,
      [tables],
    );
    if (Number(owners.rows[0].mismatch)) differences.push("table ownership");
    return differences;
  } finally {
    await reference.close();
  }
}
