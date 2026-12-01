---
'@naulabsco/auth-core': minor
---

Add an optional transactional refresh rotation: `issueRefresh` and the new `rotateRefresh` accept an `AuthTransaction`, and `RefreshService` runs rotation inside the configured `UnitOfWork`.
