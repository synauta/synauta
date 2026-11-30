import { sql } from 'drizzle-orm';
import { check, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

// Authentication identity is a non-secret subject reference, never a bearer token.
export const owners = pgTable('owners', {
  id: uuid('id').defaultRandom().primaryKey(),
  displayName: text('display_name').notNull(),
  authIdentity: text('auth_identity').notNull().unique(),
  createdAt: timestamp('created_at', {withTimezone: true}).defaultNow().notNull()
}, table => [check('owners_display_name_length', sql`char_length(${table.displayName}) between 1 and 100`)]);
