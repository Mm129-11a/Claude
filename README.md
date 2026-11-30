# Elite Football League — web + bot de Discord

Se publica desde esta rama (`liga-dt`).

- **Northflank:** servicio combinado desde GitHub, rama `liga-dt`, build con el `Dockerfile`, puerto `3000` público (HTTP).
- **Render:** comando de inicio `npm start`.

## Variables de entorno (Render → Environment)

| Variable | Para qué sirve |
| --- | --- |
| `DISCORD_TOKEN` | Token del bot (Discord Developer Portal → Bot). **Secreto.** |
| `CLIENT_SECRET` | Secreto OAuth2 de la app de Discord, para entrar a la web. **Secreto.** |
| `DATABASE_URL` | Base de datos Postgres (Neon) donde se guarda la liga. |
| `SESSION_SECRET` | Clave fija para que las sesiones de la web no se cierren al reiniciar. |
| `ANNOUNCE_CHANNEL_ID`, `TIMEZONE` | Canal de anuncios y zona horaria. |
| `BASE_URL` | Dirección pública de la web (en Northflank, la que te da el servicio, sin `/` al final). |

En Discord Developer Portal → OAuth2 → Redirects añade: `<BASE_URL>/auth/callback`
