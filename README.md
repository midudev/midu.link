# midu.link

Acortador de URLs de [midudev](https://midu.dev). Construido con [Astro](https://astro.build). Desplegado en [Cloudflare Workers](https://developers.cloudflare.com/workers/). Analytics de clicks con [D1](https://developers.cloudflare.com/d1/).

## Estructura

```text
/
├── public/
│   └── _headers               # Cabeceras de seguridad y Cache-Control de los assets
├── src/
│   ├── assets/fonts/          # Geist Mono, Geist Pixel y Geist (subset latino, vía la API de fuentes de Astro)
│   ├── worker.ts              # Redirecciones, registro de clics, /api/stats y caché
│   ├── data/
│   │   └── links.json         # Todos los enlaces cortos
│   ├── lib/
│   │   ├── db.ts              # Contadores diarios en D1
│   │   ├── links.ts           # Map slug → URL
│   │   └── youtube.ts         # Abre los enlaces de YouTube en la app (Android e iOS)
│   ├── layouts/
│   │   └── Layout.astro
│   └── pages/
│       ├── index.astro        # Homepage con sparklines
│       ├── 404.astro
│       ├── aws-nerdearla.astro # Landing especial (ruta estática, sin redirect)
│       └── stats/[slug].astro # Analíticas de un enlace bajo demanda
├── astro.config.mjs
├── cloudflare.config.ts   # Config del Worker para `cf` (wrangler.jsonc se mantiene para Workers Builds)
├── wrangler.jsonc
└── package.json
```

## Cómo funciona

Los enlaces se definen en `src/data/links.json`. Cada entrada tiene un `slug` y una `url` destino:

```json
{ "slug": "youtube", "url": "https://www.youtube.com/channel/UC8LeXCWOalN8SxlrPcG-PaQ" }
```

Cloudflare sirve la portada y los archivos estáticos directamente. Las peticiones que no coinciden con ningún archivo y las de las landings especiales llegan a `src/worker.ts`. El Worker carga Astro bajo demanda.

- **Enlace corto** (`/youtube`): el Worker resuelve el slug en memoria y responde `302` sin pasar por Astro. El contador diario se incrementa en D1 después de responder (`ctx.waitUntil`): el redirect **nunca** espera a la base de datos.
- **Enlace corto a YouTube** (`/git`): en Android e iOS, el Worker responde con una página mínima que abre la app de YouTube (vídeos, listas y canales) y, si no está instalada, va a la web. En escritorio y para los bots es un `302` normal. Es automático: basta con poner la URL de YouTube en `links.json`.
- **Landing especial** (`/mwc`): el Worker cuenta la visita igual que un enlace corto y sirve el HTML estático.
- **`/api/stats`** devuelve JSON directamente desde el Worker. D1 agrupa los contadores de la última semana por día UTC y el Worker completa los días sin clics con ceros. La respuesta se guarda 30 segundos y comparte caché con `/api/stats/`.
- **`/stats/<slug>`** usa Astro para renderizar los últimos 30 días y el resumen histórico. La página se guarda 60 segundos. Las variantes con y sin barra final tienen URL canónicas distintas y se guardan por separado.
- Cualquier otra ruta: Astro responde con la página 404 prerenderizada.

En ambas rutas de estadísticas, `GET` y `HEAD` comparten caché e ignoran los parámetros de consulta. Cuando falta una entrada, las peticiones simultáneas a la misma clave dentro de una instancia del Worker esperan a que la primera termine de guardarla. Otras instancias pueden consultar D1 en paralelo.

La portada muestra los totales semanales y dibuja cada gráfico de siete días cuando se acerca a la zona visible.

## Landings especiales

Algunos slugs no redirigen: son páginas propias. Basta con crear `src/pages/<slug>.astro`: el HTML prerenderizado se sirve como asset estático antes de llegar al Worker. Ejemplo: `midu.link/aws-nerdearla`. Para contar sus visitas, su slug tiene que estar en `specialLandings` (`src/lib/links.ts`) y su ruta en `assets.runWorkerFirst` (`cloudflare.config.ts`): el Worker cuenta la visita y sirve el HTML estático. No hay ningún endpoint público para sumar clics.

## Base de datos

Los clics se guardan en D1 (binding `DB`, base de datos `midu-link`), en una tabla `clicks_daily` con un contador por slug y día UTC. No hay que configurar nada:

- **En local**, `bun run dev` y `bun run preview` usan una copia SQLite en `.cloudflare/state`, así que nunca tocan los datos de producción.
- **En producción** se usa la base de datos `midu-link`, con su `id` fijado en `cloudflare.config.ts`.
- **La tabla** la crea el Worker en la primera consulta que no la encuentra.

Para consultar los datos de producción:

```bash
bun run cf d1 query 9e253029-8ea7-4453-ba3b-055a9bb4364b --sql "SELECT * FROM clicks_daily ORDER BY day DESC LIMIT 20"
```

## Comandos

| Comando        | Acción                                                     |
| :------------- | :--------------------------------------------------------- |
| `bun install` | Instala dependencias                                       |
| `bun run dev`  | Servidor de desarrollo (workerd) en `localhost:4321`       |
| `bun run build` | Build de producción en `./dist/`                           |
| `bun run preview` | Preview del build en workerd, igual que en producción      |
| `bun run deploy` | Build + `cf deploy` (Worker en el dominio midu.link)       |

`bun run dev`, `bun run build` y `bun run deploy` ejecutan antes `cf workers types`, que genera `.cloudflare/types/index.d.ts` con los tipos de los bindings.
