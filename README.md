# ColdCare · Frontend

Panel web de monitoreo de cadena de frío farmacéutica (2–8 °C): React 19, Vite,
Tailwind CSS v4, Radix UI e i18next (español e inglés, tema claro y oscuro).

## Dos modos de datos

| Comando | Datos | Uso |
|---|---|---|
| `npm run dev` | **Backend real** y sensores IoT, por `/api` y SSE | Operación y pruebas integradas |
| `npm run dev:demo` | Simulados en memoria, con cuentas demo | Presentaciones sin backend |

El modo backend no incluye ningún dato ni cuenta de demostración: el build lo
verifica (`npm run verificar:bundle`).

## Conectar el IoT en local

El front queda listo para leer los sensores en cuanto el backend los recibe:
no hay que tocar código.

1. **Backend** ([ColdCare1023/Backend](https://github.com/ColdCare1023/Backend)):
   sigue su README (variables `DATABASE_URL`, `MQTT_*` del broker donde publica el
   ESP32, `alembic upgrade head`, `python -m scripts.seed_dev`) y arráncalo con
   `uvicorn src.interface.main:app --reload` en `http://localhost:8000`.
2. **Frontend**:

   ```bash
   npm install
   npm run dev
   ```

   Abre `http://localhost:5173`. Vite reenvía `/api` y el flujo SSE al backend,
   así que no hay CORS que configurar. Para usar otro backend (por ejemplo el de
   Railway), copia `.env.example` a `.env.local` y define `COLDCARE_BACKEND_URL`.
3. **Alta del equipo** (rol administrador): *Dispositivos → Registrar equipo* con
   el mismo `device_id` que tiene el firmware. Copia el token que aparece una
   sola vez, crea con él el usuario del nodo en el broker, grábalo en el ESP32
   (`nvs set mqtt_token`) y confirma la operación desde *Opciones* del equipo.
4. **Encender el nodo**: cada lectura llega por MQTT al backend y de ahí al
   *Monitoreo* por SSE, sin recargar. El rótulo «En vivo» indica el flujo activo;
   «Reconectando…» significa que el backend no responde y el cliente reintenta
   solo (1 s, 2 s, 4 s… hasta 30 s).

Notas:

- La sesión vive solo en memoria: recargar la página la cierra (control de
  seguridad, no un fallo).
- La primera vez cada cuenta acepta el aviso de privacidad (Ley N.° 29733); las
  pantallas cargan sus datos después de aceptarlo.
- Las horas se muestran en la zona del navegador. El backend trabaja en UTC; si
  omite la zona (SQLite en desarrollo), el cliente la asume UTC.

## Variables de entorno

Ver [`.env.example`](.env.example). Ninguna variable `VITE_*` puede contener
secretos: quedan dentro del JavaScript publicado.

## Decisiones provisionales

Decisiones tomadas para que el código cumpla el texto del criterio. Son
**decisión provisional, pendiente de ratificar con el asesor**.

- **HU-31 esc. 4 (rango de la curva desde el panel de filtros).** La curva del
  monitoreo abre con las últimas 24 h y conserva los atajos 1 h / 24 h / 7 d.
  Además, en el panel «Consultas de la farmacia» (Historial, HU-36), las
  fechas «Desde» y «Hasta» aplicadas mueven también la curva del tablero a ese
  periodo (`useMonitoreoTermico` y `useSerieTermica` reciben el periodo). La
  curva lo indica con «Periodo del filtro: …». Con solo «Desde» el periodo
  queda abierto («desde … hasta ahora»): la curva sigue recibiendo lecturas en
  vivo y la serie agregada se sigue refrescando; solo un periodo con «Hasta»
  en el pasado queda fijo. Un atajo o quitar las fechas
  devuelve la curva a la ventana móvil. Para revertirlo basta con no pasar
  `onCambiarPeriodo` en `DashboardPage` (el panel vuelve a cambiar solo los
  atajos).
- **HU-36 esc. 1 (total de la tabla frente a la curva).** La tabla y su
  `X-Total-Count` filtran por hora de llegada y cuentan todos los orígenes; la
  curva (`/api/lecturas/serie`) filtra por hora de captura y su
  `total_lecturas` cuenta solo lecturas del nodo con hora. Sin lecturas
  reancladas que crucen un extremo, `X-Total-Count = total_lecturas +
  lecturas_sin_hora + lecturas_manuales`, y el Historial explica la diferencia
  bajo la curva. Una lectura reanclada que llega después de «Hasta» la cuenta
  la curva y no la tabla: alinear el criterio de la tabla queda pendiente en
  el backend (`contar`/`listar` de `lectura_repository.py`). Fijado en
  `src/tests/application/hooks/historialTotalSerie.test.ts`.
- **HU-32 esc. 2 (indicador «en amarillo»).** El aviso «Reconectando al flujo
  de lecturas…» usa el token `warning` (ámbar: `#b45f06` con texto `#8a4b06`
  en tema claro; `#e4a23a`/`#f5b94f` en oscuro) y se toma como el «amarillo»
  del criterio. Un amarillo puro (`#ffff00`) sobre fondo blanco no alcanza el
  contraste mínimo de WCAG 1.4.3 para texto. Los tiempos del indicador (cambio
  inmediato al cortar, reintentos a 1 s, 2 s, 4 s… con tope de 30 s y vuelta a
  «En vivo» al reabrir) están fijados en
  `src/tests/presentation/pages/dashboard/IndicadorConexionSse.test.tsx`.
  Para cambiar el tono basta con ajustar `--color-warning-600/700` en
  `src/index.css`.

## Calidad

```bash
npm run typecheck
npm run lint
npm run test:run
npm run test:e2e
```

## Despliegue

Vercel con backend en Railway: [DESPLIEGUE.md](DESPLIEGUE.md).
