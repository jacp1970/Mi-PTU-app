# Mi PTU — Especificación de Aplicación Web (PWA)

## 1. Visión General y Stack Tecnológico
**Mi PTU** es una aplicación web progresiva (PWA) *Mobile-First* para el control colaborativo de tratamientos médicos, stock de medicamentos por cajas/caducidades y lista inteligente de farmacia, organizada en entornos familiares sincronizados en tiempo real.

- **Frontend:** React + Tailwind CSS (diseño responsive enfocado a móvil, instalable como PWA).
- **Backend y Tiempo Real:** Supabase (Auth, PostgreSQL, Storage privado y Supabase Realtime).
- **Escáner de Códigos:** `html5-qrcode` (soporte para EAN-13 y DataMatrix GS1 desde la cámara del móvil).
- **Generador de Código de Barras:** `jsbarcode` (para renderizar el código de barras de la tarjeta sanitaria en alto contraste).
- **API de Medicamentos (España):** API REST pública de CIMA (AEMPS): `https://cima.aemps.es/cima/rest/medicamento?cn={CN}`.
- **IA para lectura de documentos:** Gemini API (extracción estructurada en JSON desde PDF o foto del Plan de Tratamiento Único - PTU).

---

## 2. Usuarios, Entornos Familiares y Permisos
- **Acceso obligatorio por registro:** Inicio de sesión y registro con correo electrónico y contraseña (o Google) mediante Supabase Auth.
- **Múltiples grupos familiares:** Un usuario registrado puede crear o pertenecer a varios **Grupos Familiares** independientes (ej. *"Casa Abuelos"*, *"Casa Padres"*).
- **Sistema de invitaciones:**
  - Cualquier miembro puede generar un **enlace de invitación** único para un grupo familiar.
  - Al abrir el enlace, si el invitado no tiene cuenta, se le redirige al registro/login y, tras autenticarse, puede aceptar la invitación para unirse automáticamente al grupo.
- **Roles:** Todos los usuarios pertenecientes a un grupo familiar tienen **rol de Administrador** dentro de ese grupo (pueden crear/editar pacientes, pautas, stock y tarjetas sanitarias).
- **Seguridad (RLS):** Row Level Security estricto en Supabase; un usuario solo puede leer/escribir datos e imágenes de los grupos familiares a los que pertenece.

---

## 3. Gestión de Pacientes (Perfiles) y Tarjeta Sanitaria
Dentro de cada grupo familiar se pueden registrar múltiples **Pacientes (Perfiles)**:
- **Datos del perfil:**
  - Nombre o alias (obligatorio).
  - Fecha de nacimiento (opcional).
- **Tarjeta Sanitaria:**
  - Posibilidad de adjuntar la tarjeta sanitaria del paciente mediante **foto o archivo PDF** (guardada en Supabase Storage privado, comprimida para carga rápida).
  - Campos editables para los datos clave de la tarjeta: **Código CIP / TSI** (texto para generar el código de barras) y notas relevantes (ej. centro de salud o titular).

---

## 4. Plan de Tratamiento Único (PTU) y Posología
Cada paciente tiene su propio Plan de Tratamiento, que se puede configurar de dos formas:
1. **Manual:** Añadir medicamentos y sus tomas diarias (dosis por toma y horarios exactos).
2. **Importación de PTU (PDF, JPG o Foto con cámara):**
   - El usuario sube el documento o hace una foto al PTU.
   - Se envía a la API de Gemini para extraer un JSON con la lista de medicamentos, principio activo, dosis por unidad, pauta horaria (ej. `09:00`, `21:00`), indicación y sugerencia de modo (`automatico` o `manual`).
   - **Pantalla de revisión obligatoria:** Antes de guardar, el usuario ve todos los medicamentos detectados en tarjetas totalmente editables para corregir, añadir o eliminar cualquier dato.
- Una vez guardado, el PTU siempre se puede editar y modificar en su totalidad.

---

## 5. Control de Stock, Cajas/Caducidades y Descuento
### 5.1. Alta de Medicamentos
Se pueden registrar medicamentos de tres formas:
1. **Desde el PTU importado.**
2. **Escaneando la caja (EAN-13 o DataMatrix):**
   - Si es EAN-13 (`847000XXXXXX...`), extrae el Código Nacional (6 dígitos) y consulta la API de CIMA para autocompletar nombre, principio activo, dosis/formato y unidades por envase.
   - Si es DataMatrix (GS1), extrae además el **lote y la fecha de caducidad** automáticamente.
3. **Manualmente:** Rellenando el formulario.

### 5.2. Datos de cada Medicamento
- Nombre comercial.
- Principios activos y dosis por comprimido/unidad (ej. *500 mg*).
- Breve descripción de para qué está indicado el fármaco.
- Stock mínimo de aviso (configurable en unidades o días de margen).
- **Gestión de Cajas / Envases (Lotes):**
  - El stock total se compone de las **cajas registradas**.
  - **Regla obligatoria:** Para registrar cada caja debe constar su **fecha de caducidad** (introducida manualmente o leída del DataMatrix/QR).
  - **Visualización compacta de cajas repetidas:** Si un medicamento tiene varias cajas en stock, no se repite toda la ficha del fármaco; debajo del medicamento se muestra una lista compacta donde cada caja solo muestra su **código de identificación/lote, unidades restantes y fecha de caducidad** (ordenadas por caducidad más próxima - sistema FEFO).

### 5.3. Modos de Descuento de Stock (Configurable por Medicamento)
Cada medicamento puede configurarse en uno de estos dos modos:
- **Modo Automático (según PTU):**
  - Descuenta automáticamente las unidades según las horas y dosis programadas en el PTU, sin necesidad de pulsar "Tomado".
  - **Regla técnica anti-descuadre:** Usar siempre un punto de referencia (`stock_base` + `fecha_hora_referencia`). El stock actual se calcula en tiempo real restando las tomas programadas transcurridas desde `fecha_hora_referencia`. Al añadir una caja nueva, editar la pauta o hacer un ajuste manual, el sistema congela el stock actual calculado, aplica el cambio y guarda el nuevo `stock_base` con `fecha_hora_referencia = NOW()`.
- **Modo Manual:**
  - El stock no baja solo con el reloj. Al llegar la hora de la toma (o cuando se administre), el usuario pulsa un botón rápido (`-1`, `-0.5` o cantidad personalizada) para descontar la dosis administrada.

---

## 6. Vista "Farmacia" (Lista de Compra Inteligente)
Al pulsar el botón/pestaña **Farmacia**, la app muestra la lista organizada por paciente (con selector rápido de paciente):
1. **Encabezado del Paciente (Tarjeta Sanitaria):**
   - Muestra en primer plano el **código de barras de la tarjeta sanitaria** generado en blanco y negro de alto contraste (listo para leer con el escáner de la farmacia).
   - Datos principales del paciente (Nombre, CIP/TSI) y botón para abrir la foto/PDF original de la tarjeta a pantalla completa.
2. **Lista automática de medicamentos a comprar:**
   - Se genera automáticamente con todos los medicamentos de ese paciente cuyo stock actual sea igual o inferior al **stock mínimo configurado**.
   - Muestra cuántas unidades quedan y cuántas cajas se recomienda comprar.
3. **Reposición rápida:**
   - Botón **"Registrar compra / Añadir caja"** en cada medicamento de la lista (o escaneando directamente la caja nueva con la cámara).
   - Pide/lee la fecha de caducidad de la nueva caja, suma sus unidades al stock y retira automáticamente el medicamento de la lista de pendientes.

---

## 7. Sincronización en Tiempo Real
- Utilizar **Supabase Realtime** (Postgres Changes) suscrito al `family_group_id` activo.
- Cualquier alta de medicamento, descuento manual, compra en farmacia, cambio en el PTU o nuevo paciente debe reflejarse **al instante** en todos los dispositivos conectados al mismo grupo familiar sin necesidad de recargar la página.

---

## 8. Guía de Diseño, UI e Iconografía 3D
- **Estilo visual:** Interfaz limpia, moderna y muy gráfica (*Mobile-First*), inspirada en el estilo amigable de la mascota 3D de **Mi PTU**.
- **Paleta de colores:**
  - Fondo general: `#F8FAFC`
  - Tarjetas: `#FFFFFF` con borde `1px solid #E2E8F0` y esquinas redondeadas (`16px`)
  - Color primario: `#0284C7` (azul limpio) | Secundario: `#0D9488` (turquesa farmacia)
  - Semáforo de stock: Verde (`#16A34A`), Ámbar (`#D97706`), Rojo (`#DC2626`)
- **Tipografía:** Sans-serif redondeada y legible (`Plus Jakarta Sans` o `Inter`). Usar `tabular-nums` en contadores de stock y fechas de caducidad.
- **Botones con ilustraciones 3D:**
  - Los accesos principales (barra inferior y tarjetas de menú) deben usar **iconos ilustrados en 3D** coherentes con la mascota farmacéutico:
    - **Grupos / Familia:** `/icons/familia-3d.png` (ilustración 3D de una familia).
    - **Pacientes:** `/icons/tarjeta-paciente-3d.png` (ilustración 3D de una tarjeta sanitaria).
    - **Farmacia:** `/icons/farmacia-3d.png` (ilustración 3D de una farmacia con cruz verde).
    - **Botiquín / Stock:** `/icons/botiquin-3d.png` (ilustración 3D de un botiquín o pastillas).
    - **Escanear / PTU:** `/icons/escaner-3d.png` (ilustración 3D de cámara/documento).
  - *Nota de implementación:* Preparar los componentes de botones para cargar estas imágenes desde `/public/icons/` con un tamaño generoso y limpio, incluyendo un icono SVG de respaldo (*fallback*) mientras se colocan los archivos PNG definitivos.
- **Zonas táctiles:** Botones grandes (mínimo `48px` de altura) pensados para uso cómodo con una mano.

---

## 9. Esquema Base de Datos (Supabase / PostgreSQL)
- `family_groups`: `id`, `name`, `invite_code`, `created_by`, `created_at`
- `family_members`: `id`, `family_group_id`, `user_id`, `role` (`'admin'`), `joined_at`
- `patients`: `id`, `family_group_id`, `name`, `birth_date` (nullable), `cip_code`, `health_card_url`, `created_at`
- `medications`: `id`, `patient_id`, `cn_code`, `name`, `active_ingredient`, `dose_per_unit`, `indication`, `discount_mode` (`'auto' | 'manual'`), `schedule_times` (JSONB: `[{time, dose}]`), `min_stock`, `stock_base`, `reference_timestamp`, `units_per_box`
- `medication_boxes`: `id`, `medication_id`, `batch_code` (código/lote), `expiry_date`, `initial_units`, `remaining_units`, `created_at`