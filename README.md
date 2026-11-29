# Elite Football League — web + bot de Discord

Se publica en Render desde esta rama (`liga-dt`). Comando de inicio: `npm start`.

## Variables de entorno (Render → Environment)

| Variable | Para qué sirve |
| --- | --- |
| `DISCORD_TOKEN` | Token del bot (Discord Developer Portal → Bot). **Secreto.** |
| `CLIENT_SECRET` | Secreto OAuth2 de la app de Discord, para entrar a la web. **Secreto.** |
| `DATABASE_URL` | Base de datos Postgres (Neon) donde se guarda la liga. |
| `SESSION_SECRET` | Clave fija para que las sesiones de la web no se cierren al reiniciar. |
| `ANNOUNCE_CHANNEL_ID`, `TIMEZONE` | Canal de anuncios y zona horaria. |

En Discord Developer Portal → OAuth2 → Redirects añade: `https://<tu-servicio>.onrender.com/auth/callback`
