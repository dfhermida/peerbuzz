# PeerBuzz estático

Esta versión funciona como un sitio estático, sin instalar dependencias, ejecutar una compilación ni desplegar el servidor Node.js del prototipo original. Carga PeerJS 1.5.5 desde jsDelivr y usa **PeerJS Cloud** para establecer los canales WebRTC. El anfitrión mantiene el estado de la sala y calcula el ranking en su navegador. [Documentación de PeerJS](https://peerjs.com/client/faq)

## Publicar en GitHub Pages

- Si Pages publica desde la raíz de la rama, sube `standalone/` y abre `https://TU-USUARIO.github.io/TU-REPO/standalone/`.
- Para publicar solo esta versión en la raíz del sitio de Pages, configura GitHub Actions como origen y usa `path: standalone` en el paso de `actions/upload-pages-artifact`. Otra opción es copiar el contenido de `standalone/` a la raíz de una rama exclusiva para Pages. [Orígenes de publicación](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site) · [Flujo de GitHub Actions](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)

El QR usa la URL real de la página, incluida la ruta del repositorio. Usa la URL pública con HTTPS para acceder desde un móvil con datos. Si quieres probarlo solo en tu equipo antes de subirlo, sirve esta carpeta por HTTP con `python3 -m http.server 8000 --directory standalone` y abre <http://localhost:8000>. Ese comando sirve archivos y PeerJS Cloud sigue requiriendo Internet.

## Jugar

1. Crea una sala en la vista **Anfitrión**. Proyecta el vídeo de demostración con objetivo en `00:08` o carga tu propio vídeo y elige el instante objetivo.
2. En otro navegador o dispositivo, escanea el QR o abre **Participante** e introduce el código. Escribe un nombre libre para entrar.
3. Inicia la ronda y pulsa una vez por persona cuando ocurra el evento. Al acabar el vídeo se publica el ranking con la distancia al objetivo y la indicación de antes o después.

La lista del anfitrión muestra los participantes conectados. Una respuesta confirmada se conserva si el participante se desconecta. Si la conexión se pierde sin un cierre limpio, la lista se actualiza al detectar que el dispositivo ya no responde. Las salas necesitan activa la pestaña del anfitrión. Una recarga en esa pestaña recupera la sala y el ranking guardados en la sesión del navegador. Si se recarga durante el vídeo, el anfitrión puede cancelar la ronda o publicar el ranking si ya se había alcanzado el objetivo.

PeerJS mantiene una conexión WebRTC por participante. La versión fijada trae servidores STUN y TURN en su configuración por defecto, pero la conectividad depende de cada red y del servicio público. Conviene verificarla con el Wi‑Fi del anfitrión y móviles usando datos antes de un evento. [Configuración del cliente PeerJS 1.5.5](https://github.com/peers/peerjs/blob/v1.5.5/lib/util.ts)

El generador QR local es una adaptación a módulos de navegador del código de Kazuhiko Arase distribuido con [qrcode-terminal](https://github.com/gtanner/qrcode-terminal). Conserva los avisos de licencia en `vendor/qr-code`.
