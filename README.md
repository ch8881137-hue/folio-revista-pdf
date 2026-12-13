# Folio: Estantería Digital y Visor de Revistas PDF

Plataforma local propia para exhibir tus libros, catálogos e informes PDF en **estantes arquitectónicos** con portadas 3D generadas automáticamente y leerlos como **revista interactiva a 60/120 fps** tanto en **computadora** como en **celular**.

## Inicio rápido

1. Haz doble clic en **`Iniciar-Visor.bat`** (o ejecuta `node server.mjs`).
2. Se abrirá `http://127.0.0.1:4173` en tu navegador.
3. Para abrirlo en tu **celular** en la misma red Wi-Fi, entra desde el navegador del teléfono a la dirección `Celular: http://...` que muestra la ventana del servidor.

## Gestión de contenido (Login y Subida de PDFs)

1. En la barra superior derecha haz clic en **`Acceso`**.
2. Credenciales por defecto:
   - **Usuario:** `admin`
   - **Contraseña:** `admin123`
   *(Puedes personalizarlas definiendo las variables de entorno `FOLIO_USER` y `FOLIO_PASS` antes de iniciar `server.mjs`)*.
3. Al iniciar sesión aparecerá el botón **`Subir PDF`**, la opción para **renombrar la estantería** y el botón `×` sobre cada libro para quitarlo del estante.
4. Todo PDF que subas se guarda permanentemente en la carpeta `samples/` y se registra en `library.json`.

## Lectura y Pantalla Completa (PC y Celular)

- Haz clic en cualquier portada del estante para abrir el visor de revista.
- Usa **`Pantalla completa`** (o la tecla `F`) para ocultar toda la interfaz y leer a pantalla completa real tanto en monitor como en celular (con botón flotante `Salir` arriba a la derecha o tecla `Esc`).
