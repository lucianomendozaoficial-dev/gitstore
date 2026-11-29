# GitStore

Dashboard estático para publicar carpetas web en **GitHub Pages** sin usar la terminal, Git ni configurar GitHub Actions a mano.

Conectas un repositorio con su URL y un token personal, eliges la carpeta de tu sitio y GitStore hace el resto:

1. crea el repositorio si todavía no existe;
2. sube los archivos con la API de Git de GitHub;
3. crea un commit y actualiza la rama;
4. activa GitHub Pages usando esa rama como origen;
5. te devuelve la URL pública del sitio.

No hay backend, base de datos ni servidor intermediario. Todo se ejecuta en el navegador y habla directamente con `api.github.com`.

![Panel de GitStore](preview.png)

---

## Inicio rápido

No necesita build ni dependencias.

```bash
# Opción 1: servidor local incluido
node serve.mjs

# Opción 2: cualquier servidor estático
npx serve .
```

Abre <http://127.0.0.1:4173>.

También puedes abrir `index.html` directamente, aunque se recomienda servirlo por HTTP para que el portapapeles y el selector de carpetas funcionen en todas las condiciones.

Requisitos:

- Un navegador moderno (Chrome, Edge, Firefox o Safari recientes).
- Node.js 18+ solo si usas el servidor incluido. La aplicación en sí es HTML, CSS y JavaScript.
- Una cuenta de GitHub con Pages habilitado para tu plan.

---

## Cómo se usa

1. **Crea un token de GitHub.** Desde el panel o la guía rápida hay un enlace directo.
   - Token clásico: alcance **`repo`**.
   - Token fine-grained: permisos de repositorio **Contents: Read & write** y **Pages: Read & write**. Si vas a crear repositorios desde GitStore, agrega también **Administration: Read & write**.
2. **Conecta el repositorio.** Pega una URL como `https://github.com/tu-usuario/mi-web` o el formato corto `tu-usuario/mi-web`.
   - Si el repositorio existe, GitStore comprueba el acceso.
   - Si no existe, lo crea como **público** (o privado, según elijas). GitHub Pages en repos privados requiere un plan de pago.
3. **Sube la carpeta.** Arrástrala al panel o selecciónala con el explorador. Se conservan las subcarpetas y **cualquier tipo de archivo**: HTML, CSS, JS, imágenes, `.py`, JSON, fuentes, etc. No hay filtro por extensión. Solo se omiten `.git`, `node_modules`, `__MACOSX` y archivos del sistema como `.DS_Store`.
4. **Publica.** La app verifica el repositorio, sube los archivos, crea el commit, mueve la rama predeterminada y activa Pages.

> GitHub Pages es un hosting estático: sube archivos `.py` sin problema, pero no ejecuta Python ni ningún código del lado del servidor.

Después del primer despliegue, la tarjeta del proyecto permite **Actualizar** el sitio con otra carpeta, abrir la página, copiar la URL, generar un **código QR** o administrar el token. La tarjeta intenta mostrar el **favicon real** de tu sitio.

---

## Qué permisos necesita el token

| Permiso | Para qué |
| --- | --- |
| **Contents: Read & write** | Crear blobs, árboles y commits. |
| **Pages: Read & write** | Activar y configurar GitHub Pages. |
| **Administration: Read & write** | Crear el repositorio desde GitStore. Solo si el repo no existe. |
| **Metadata: Read** | Se incluye automáticamente en los tokens fine-grained. |

El token clásico con alcance `repo` cubre todos estos casos.

Si tu organización usa SSO, autoriza el token para esa organización después de crearlo. Si la organización restringe la creación de repositorios o los permisos de Pages, puede que la app no pueda completar la configuración automática; en ese caso el código queda subido y puedes activar Pages manualmente desde **Settings → Pages** del repositorio.

---

## Si el sitio quedó como “Pages pendiente”

Esto significa que **los archivos sí se subieron y el commit sí está en la rama**, pero GitHub no autorizó la activación automática de Pages. No hace falta volver a subir la carpeta.

### Activarlo manualmente

1. Abre el repositorio en GitHub y entra a **Settings → Pages**.
2. En **Build and deployment**, elige **Deploy from a branch**.
3. Selecciona la rama por defecto (por ejemplo `main`) y la carpeta **`/ (root)`**. Guarda los cambios.
4. Espera uno o dos minutos a que GitHub termine la primera compilación.

La URL del sitio es:

```text
https://USUARIO.github.io/REPOSITORIO/
```

Por ejemplo, para `maria/mi-landing` → `https://maria.github.io/mi-landing/`. Si el repositorio se llama `USUARIO.github.io`, la URL es `https://USUARIO.github.io/`. La app muestra y permite copiar la URL esperada en la tarjeta de la página y en el modal de activación.

### Después de activarlo

En GitStore, abre el menú **⋯** de la tarjeta → **Cómo activar Pages** → **Verificar si ya está activo**. Si el token tiene permiso de lectura de Pages, la tarjeta pasa a **Publicada** y habilita el enlace al sitio.

### Para que la próxima vez lo active solo

Actualiza el token de la página (menú **⋯** → **Actualizar token**):

- Token clásico: alcance **`repo`**.
- Token fine-grained: **Contents: Read & write** y **Pages: Read & write**. Si quieres crear repositorios, agrega **Administration: Read & write**.

Los repositorios privados necesitan un plan de GitHub que incluya Pages para repositorios privados. En organizaciones, el propietario puede tener una política que bloquee Pages.

---

## Qué pasa exactamente con los archivos

GitStore usa la API de Git Data de GitHub:

1. Lee la referencia de la rama predeterminada.
2. Si el repositorio está vacío, lo inicializa con `.nojekyll` (la API de Git no permite crear el primer commit en un repo vacío).
3. Genera un blob por archivo.
4. Crea un árbol con las rutas de la carpeta seleccionada.
5. Crea un commit y mueve la rama sin `force`.
6. Configura GitHub Pages con esa rama y la raíz `/` como origen.

Por defecto, la opción **Reemplazar el contenido del repositorio** está activada: el nuevo árbol contiene exactamente los archivos de la carpeta (más `.nojekyll` si falta). Los archivos que hayan quedado de despliegues anteriores se eliminan del repositorio. Puedes desactivar esa opción para hacer una actualización incremental.

La rama que se usa es la **rama predeterminada del repositorio**. Si Pages estaba configurado desde otra rama, al publicar desde GitStore se cambia el origen de Pages a la rama predeterminada.

### Límites de esta interfaz

- Hasta **2.000 archivos** por despliegue.
- Hasta **50 MB por archivo**.
- Hasta **100 MB por carpeta/despliegue**.

Los límites existen para que la API de GitHub y el navegador no se saturen. Si tu sitio es más grande, conviene usar Git directamente o un flujo de GitHub Actions. GitHub Pages también tiene sus propios límites de tamaño y cantidad de builds.

Si falta `index.html` en la raíz, la app te avisa antes de publicar. Sin ese archivo, GitHub Pages mostrará un 404 o un listado de archivos según la configuración.

---

## Favicon y código QR

### El icono de cada página

GitStore intenta usar el icono que ya tiene el sitio:

- Al desplegar, busca el `<link rel="icon">` de `index.html` y también `favicon.ico`, `favicon.png`, `favicon.svg` y `apple-touch-icon.png` dentro de la carpeta. Si el archivo pesa menos de 180 KB, guarda una copia local para mostrarla en la tarjeta.
- Para páginas ya publicadas que todavía no tienen icono guardado, consulta el HTML público de tu sitio y busca el icono declarado. Esa consulta no incluye el token.
- Si no encuentra ninguno, recurre a las rutas habituales del sitio y, como último recurso, muestra la inicial generada.

Las páginas privadas pueden no permitir esa consulta pública; en ese caso el icono se captura la próxima vez que despliegues la carpeta.

### Código QR

Cada página publicada tiene la opción **⋯ → Código QR**. También aparece al terminar un despliegue exitoso. El QR:

- se genera **localmente** en el navegador, sin enviar la URL a ningún servicio externo;
- incluye la URL real de Pages;
- se puede descargar como PNG o usar el botón **Abrir página**.

La generación usa [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator), incluido localmente bajo licencia MIT. Su aviso de copyright está en `assets/qrcode-generator.js`.

---

## Seguridad

- El token se envía **solo** a `https://api.github.com` mediante HTTPS. La app no tiene backend ni telemetría.
- Para mostrar el favicon, la app puede consultar el HTML público de tus propias páginas publicadas y cargar imágenes desde sus URLs. Esas consultas **no incluyen el token**.
- Por defecto, el token se guarda en `sessionStorage`: se mantiene al recargar la pestaña, pero desaparece al cerrar el navegador.
- Si activas **Guardar el token en este dispositivo**, se guarda en `localStorage`. Es cómodo, pero implica que cualquier persona con acceso a tu navegador y perfil podría leerlo. Usa esta opción solo en un equipo de confianza.
- El botón **Olvidar tokens** de la barra lateral borra todas las credenciales guardadas sin tocar los repositorios.
- Los datos de los proyectos (nombre, repositorio, URL de Pages, icono e historial) también se guardan en `localStorage`. Borrar los datos del sitio en el navegador elimina el panel local, pero no los repositorios.
- La política CSP de `index.html` solo permite scripts propios, conexiones a `api.github.com` y la carga de imágenes/HTML de los sitios configurados.
- Crea un token exclusivo para GitStore. Si sospechas que se filtró, revócalo desde GitHub y actualízalo en el panel.

> GitStore no está afiliado a GitHub.

---

## Solución de problemas

**“El token no es válido o expiró”.**  
Crea un token nuevo. Si es fine-grained, asegúrate de que el repositorio esté incluido en *Repository access*.

**“No encontramos el repositorio”.**  
Verifica la URL y el token. GitHub devuelve 404 tanto para un repositorio inexistente como para uno privado al que el token no tiene acceso.

**“GitHub rechazó la operación / Pages requiere permisos”.**  
El token necesita **Pages: Read & write** (fine-grained) o el alcance `repo` (clásico). En organizaciones también puede hacer falta aprobación de la política de Pages.

**Pages no carga y el repositorio es privado.**  
GitHub Pages para repositorios privados requiere un plan de pago. Prueba con un repositorio público.

**El sitio muestra un 404 después de publicar.**  
La primera compilación de Pages puede tardar cerca de un minuto. Comprueba que exista `index.html` en la raíz y revisa **Settings → Pages** en GitHub.

**Al arrastrar la carpeta aparece un error sobre “Data URL” o “URI malformed”.**  
Es una limitación del API de arrastre de algunos navegadores, no del tamaño ni del tipo de archivos. GitStore ya intenta primero la File System Access API y, si no está disponible, usa los métodos antiguos. Si tu navegador igualmente bloquea el arrastre, usa el selector de carpetas haciendo clic en la zona de carga. También ayuda abrir GitStore con `npm start` en `http://127.0.0.1:4173` en lugar de hacer doble clic en `index.html`.

**“GitHub limitó las solicitudes”.**  
Se alcanzó el límite de la API. Espera al tiempo indicado y reintenta. Para sitios con miles de archivos, usa Git directamente.

**La rama está protegida.**  
GitStore no hace force push. Si la rama predeterminada requiere pull requests o revisión, la actualización será rechazada. Publica en una rama sin protección o ajusta la configuración del repositorio.

**Quiero cambiar el nombre visible de una página.**  
Por ahora se define al conectarla. Puedes eliminarla del panel y volver a conectarla sin perder el repositorio. Si necesitas cambiar solo el token, usa **Actualizar token**.

---

## Estructura del proyecto

```text
gitstore/
├── index.html            Interfaz completa
├── assets/
│   ├── styles.css        Sistema visual y responsive
│   ├── github.js         Cliente de API + lógica de despliegue
│   ├── qrcode-generator.js  Generador de QR local (MIT)
│   ├── app.js            Estado, vistas e interacciones
│   └── favicon.svg
├── preview.png           Captura del panel
├── serve.mjs             Servidor estático local sin dependencias
├── package.json
└── README.md
```

### Personalización

- Los colores, tipografías y radios están en las variables CSS al inicio de `assets/styles.css`.
- Los límites de archivos están en `LIMITS` dentro de `assets/app.js`.
- Los textos e instrucciones de la guía están en `index.html`.
- El flujo de API y los mensajes de la capa GitHub están en `assets/github.js`.

### Desplegar el propio GitStore

Al ser completamente estático, puedes subir esta carpeta a GitHub Pages, Netlify, Vercel o cualquier hosting estático. Si lo publicas en GitHub Pages, recuerda que la página necesita acceso de red a `api.github.com`, que ya está permitido por la CSP incluida.

No incluyas tokens en archivos del proyecto: GitStore solo los recibe en el formulario y los guarda en el almacenamiento del navegador.
