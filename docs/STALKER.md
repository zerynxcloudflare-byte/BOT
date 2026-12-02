# STALKER — isolated / disabled

STALKER has been disconnected from the Telegram bot runtime.

- No menu entry is exposed to users.
- The Worker does not import or dispatch the STALKER module.
- No STALKER report cleanup query runs on scheduled events.
- The former implementation is preserved at `isolated/stalker.js` for later review and is not part of the Worker build.
- Google Dorking and other search/OSINT execution paths are not active.

## Database preservation

Historical migrations `0006_stalker.sql` and `0008_stalker_dork_reports.sql` are intentionally retained unchanged. They are part of the applied migration history and must not be deleted, rewritten, or replayed as a cleanup operation. This change does not drop tables, alter user rows, change wallet balances, or modify any migration.

If STALKER data is to be removed later, that must be a separate, explicitly approved data-retention operation after a verified database backup.
