-- Permission precedes validation. Even a rejected sign-in result could leave
-- a page or code in the step, and the first 200 title characters in a receipt.
-- Restrict the exception to append-only history to matching system receipts.
-- The table lock and trigger change last only inside this migration transaction.
ALTER TABLE messages DISABLE TRIGGER messages_append_only;
--> statement-breakpoint
WITH affected AS (
  SELECT id, run_id, title, detail,
         title ~* 'https?:|"(url|code)\\*"|submit_turn_result.+' AS private_title
  FROM step_approvals
  WHERE detail ~* '"sign_?in\\*"'
     OR (title ~* 'submit_turn_result|^sign[-_ ]?in' AND title ~* 'https?:|"(url|code)\\*"')
), receipts AS (
  UPDATE messages m
  SET body = replace(m.body, left(a.title, 200), 'Sign-in request')
  FROM affected a
  WHERE m.run_id = a.run_id AND m.author_kind = 'system' AND m.author = 'Approval'
    AND a.private_title AND position(left(a.title, 200) in m.body) > 0
)
UPDATE step_approvals s
SET title = CASE WHEN a.private_title THEN 'submit_turn_result (sign-in)' ELSE a.title END,
    detail = regexp_replace(a.detail, '("(url|code)\\*"\s*:\s*\\*")[^"\\]*', '\1[private]', 'gi')
FROM affected a WHERE s.id = a.id;
--> statement-breakpoint
ALTER TABLE messages ENABLE TRIGGER messages_append_only;
