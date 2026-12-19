# Host integration

The host keeps the database, auth, and UI. NotiVora keeps delivery.

Mount `createNotivoraHandler` on the host HTTP server. Call `migrate()` yourself. `autoMigrate` will default to false. Importing the package will not migrate.

Nothing is tested yet. Do not send production mail with this package until a preset page says `tested`.
