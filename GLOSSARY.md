# Project glossary

These definitions cover the [planned architecture](docs/implementation-roadmap.md). The [current architecture](docs/architecture.md) documents what ships today.

| Term | Meaning |
| --- | --- |
| Instance | One independently administered installation with its own identities and policies. |
| Instance administrator | An account that manages the installation and can grant itself audited workspace access. |
| Account | An instance identity that can have zero or more workspace memberships. |
| Workspace | The tenant that owns bases, memberships, groups and policies. |
| Membership | An account's role in one workspace. Removing it does not delete the account. |
| Principal | The identity performing an operation, such as an account, service account or automation. |
| Capability | Permission to perform one action on a resource. A role groups capabilities. |
| Base | A collection of related tables under one Durable Object's write authority. |
| Table | A set of records with a shared field definition list. |
| Field | A typed attribute with a stable identifier independent of its display name. |
| Record | A row identified within a table. A cell is one field value in a record. |
| View | A saved presentation and query over a table. Hiding a field does not restrict access. |
| Window | A bounded part of an ordered query result. |
| Record revision | A concurrency marker for one record. It is distinct from the schema version. |
| Change sequence | A base-wide position in the bounded synchronization log. |
| Job | Persisted work that can resume after a runtime interruption. |
| Selection snapshot | The record identities matching a bulk operation at its start. It does not freeze permission grants. |
