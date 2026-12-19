# Coexistence

A host may run NotiVora next to AuthVora, Payvora, Filevora, or GenVora.

- The same database URL is allowed.
- Table prefixes differ.
- Env prefixes differ.
- HTTP mounts differ.
- NotiVora does not import the other packages.
- AuthVora mail uses `createAuthvoraSendMail`. See [AuthVora coexistence](coexistence-authvora.md).
