# Coexistence

A host may run NotiVora next to AuthVora, Payvora, Filevora, or GenVora.

- The same database URL is allowed.
- Table prefixes differ.
- Env prefixes differ.
- HTTP mounts differ.
- NotiVora does not import the other packages.
- AuthVora, Payvora, Filevora, and GenVora do not depend on NotiVora.
- AuthVora mail uses `createAuthvoraSendMail`. See [AuthVora coexistence](coexistence-authvora.md).
- Payvora owner notices use `payvoraOwnerNotice`. See [Payvora coexistence](coexistence-payvora.md).
- Filevora completion notices use `actorNotice`. See [Filevora coexistence](coexistence-filevora.md).
- GenVora job notices use `actorNotice`. See [GenVora coexistence](coexistence-genvora.md).
