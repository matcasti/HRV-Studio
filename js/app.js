
// HRV Studio: análisis de la variabilidad de la frecuencia cardíaca en el navegador.

const APP_VERSION = '1.1.7';
// Sube cuando cambia una fórmula: los registros guardados con una anterior se actualizan al abrir la biblioteca.
const FORMULAS = 3;

/** Escapa texto que viene de archivos o formularios antes de ponerlo en HTML. */
function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, ch => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

/** Solo deja pasar colores hexadecimales, para usarlos dentro de atributos style. */
function safeColor(v, fallback = '#00C2D4') {
  return /^#[0-9a-f]{3,8}$/i.test(String(v || '')) ? v : fallback;
}

/** Ícono del sprite de index.html. */
function ico(name, cls = '') {
  return `<svg class="ico ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

/** Mínimo y máximo sin desplegar el arreglo (un registro de 24 h desborda minOf(arr)). */
function minOf(arr) { let m = Infinity;  for (const v of arr) if (v < m) m = v; return m; }
function maxOf(arr) { let m = -Infinity; for (const v of arr) if (v > m) m = v; return m; }

const REDUCED_MOTION = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Fecha de la grabación si está en los metadatos; si no, la de importación. */
function recDate(r) {
  const d = r.metadata?.datetime ? new Date(r.metadata.datetime) : null;
  return d && !isNaN(d) ? d : new Date(r.created);
}

const csvCell = v => `"${String(v ?? '').replace(/"/g, '""')}"`;

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// ===== GLOBAL STATE =====
const state = {
  theme: 'dark',
  currentView: 'library',
  currentRecording: null,
  recordings: [],
  folders: [],
  tags: [],
  libraryView: 'grid',
  filters: { search: '', folderId: null, tags: [], sortBy: 'date-desc' },
  cleanMode: 'view',
  cleanHistory: [],
  importBuffer: null,
  importQueue: [],
  charts: {},
  settings: {
    vlfMin: 0.003, vlfMax: 0.04,
    lfMin: 0.04, lfMax: 0.15,
    hfMin: 0.15, hfMax: 0.4,
    sampEnM: 2, sampEnR: 0.2,
    slidingWinBeats: 300, slidingStepBeats: 60
  },
  // Analysis windows per recording
  windows: [],          // [{id, label, color, startBeat, endBeat, analysis}]
  activeWindowId: null,
  windowMode: false,    // true = user is drawing a new window
  windowDraft: null,    // {startBeat, endBeat} during drag
  dynamicTab: 'sliding', // active tab in non-stationary panel
  reportClinical: true  // true = incluir interpretación clínica en informes · false = modo paciente
};

// ===== METRIC INFO DEFINITIONS =====
const METRIC_INFO = {
  // Dominio temporal
  meanRR:     { n:'RR medio', d:'Promedio de los intervalos entre latidos consecutivos. Es el inverso de la frecuencia cardíaca.', c:'Σ RR / N', r:'600 a 1000 ms (100 a 60 lpm)', a:'Bajo 600 ms: taquicardia. Sobre 1000 ms: bradicardia, habitual en personas entrenadas.' },
  sdnn:       { n:'SDNN', d:'Desviación estándar de los intervalos NN. Resume la variabilidad total del registro y crece con su duración, así que solo compara registros de duración parecida.', c:'√(Σ(RRᵢ − media RR)² / (N − 1))', r:'50 a 100 ms como orientación en 5 min de reposo', a:'Un valor bajo indica poca variabilidad total. Artefactos y ectópicos lo inflan.' },
  rmssd:      { n:'RMSSD', d:'Raíz cuadrática media de las diferencias entre latidos sucesivos. Refleja sobre todo la modulación vagal y casi no depende de las tendencias lentas.', c:'√(media de (RRᵢ₊₁ − RRᵢ)²)', r:'20 a 50 ms como orientación en reposo', a:'Baja con la edad y con la frecuencia cardíaca alta. Un solo artefacto puede inflarlo.' },
  pnn50:      { n:'pNN50', d:'Porcentaje de pares de latidos sucesivos que difieren en más de 50 ms. Sigue a la modulación vagal, igual que RMSSD.', c:'NN50 / (N − 1) × 100', r:'Sobre 5 % como orientación en adultos en reposo', a:'En adultos mayores suele estar cerca de 0 y pierde sensibilidad.' },
  nn50:       { n:'NN50', d:'Cantidad de pares de latidos sucesivos que difieren en más de 50 ms.', c:'Conteo de |RRᵢ₊₁ − RRᵢ| > 50 ms', r:'Depende de la duración del registro', a:'Para comparar registros usa pNN50.' },
  pnn20:      { n:'pNN20', d:'Porcentaje de pares de latidos sucesivos que difieren en más de 20 ms. Distingue mejor que pNN50 cuando la variabilidad es baja.', c:'NN20 / (N − 1) × 100', r:'Sobre 30 % como orientación en reposo', a:'Un valor bajo indica poca variabilidad latido a latido.' },
  cv:         { n:'CV (coeficiente de variación)', d:'Variabilidad relativa a la media. Ayuda a comparar personas con distinta frecuencia cardíaca.', c:'SDNN / RR medio × 100', r:'3 a 10 % como orientación', a:'Un valor muy alto puede deberse a ectópicos sin limpiar.' },
  triIndex:   { n:'Índice triangular', d:'Total de intervalos dividido por la altura del histograma de RR. Tolera bien artefactos aislados.', c:'N / máximo del histograma (clases de 8 ms)', r:'Los valores de referencia publicados son de registros de 24 h', a:'En registros cortos depende mucho de la cantidad de latidos.' },
  sdann:      { n:'SDANN', d:'Desviación estándar de las medias de cada tramo de 5 min. Describe la variabilidad lenta y se definió para registros de 24 h.', c:'Desviación estándar de las medias por tramo de 5 min', r:'Los valores de referencia publicados son de registros de 24 h', a:'Con pocos tramos de 5 min es una estimación muy inestable.' },
  sdnni:      { n:'Índice SDNN', d:'Promedio de las desviaciones estándar de cada tramo de 5 min.', c:'Media del SDNN de cada tramo de 5 min', r:'Los valores de referencia publicados son de registros de 24 h', a:'Complementa a SDANN en registros largos.' },
  // Dominio de la frecuencia
  vlf:        { n:'VLF (muy baja frecuencia)', d:'Potencia entre 0.003 y 0.04 Hz. Su origen fisiológico está en discusión y en registros cortos caben muy pocos ciclos para estimarla.', c:'Suma de la potencia espectral en la banda VLF', r:'Sin valores de referencia útiles para registros cortos', a:'No la interpretes en registros de 5 min o menos.' },
  lf:         { n:'LF (baja frecuencia)', d:'Potencia entre 0.04 y 0.15 Hz. Tiene un aporte importante del barorreflejo, con participación vagal y simpática.', c:'Suma de la potencia espectral en la banda LF', r:'Muy variable entre personas; compara a cada persona consigo misma', a:'No mide actividad simpática. Una respiración lenta, bajo 9 por minuto, también cae en esta banda.' },
  hf:         { n:'HF (alta frecuencia)', d:'Potencia entre 0.15 y 0.4 Hz. Corresponde a la arritmia sinusal respiratoria, de origen vagal.', c:'Suma de la potencia espectral en la banda HF', r:'Muy variable entre personas; compara a cada persona consigo misma', a:'Cambia con la frecuencia y la profundidad de la respiración, aunque el tono vagal sea el mismo.' },
  lfNorm:     { n:'LF normalizada', d:'Fracción de LF dentro de la suma LF + HF. Con HF normalizada suma 100, así que las dos entregan la misma información.', c:'LF / (LF + HF) × 100', r:'Cerca de 54 en adultos en reposo supino (Task Force, 1996)', a:'Un valor alto puede deberse a menos HF y no a más LF. No es un índice simpático.' },
  hfNorm:     { n:'HF normalizada', d:'Fracción de HF dentro de la suma LF + HF. Es el complemento de LF normalizada.', c:'HF / (LF + HF) × 100', r:'Cerca de 29 en adultos en reposo supino (Task Force, 1996, que normaliza por la potencia total sin VLF)', a:'Revisa también la potencia absoluta: la proporción sola puede engañar.' },
  lfhf:       { n:'Razón LF/HF', d:'Cociente entre las potencias LF y HF. Se propuso como balance simpatovagal, una interpretación hoy muy cuestionada.', c:'LF / HF', r:'1.5 a 2.0 en adultos en reposo supino (Task Force, 1996)', a:'Cambia con la respiración, la postura y la frecuencia cardíaca. No lo uses para inferir actividad simpática.' },
  lfPeakF:    { n:'Frecuencia pico LF', d:'Frecuencia con más potencia dentro de la banda LF. En reposo suele estar cerca de 0.1 Hz, la oscilación asociada al barorreflejo.', c:'Máximo del espectro en la banda LF', r:'Cerca de 0.1 Hz', a:'Si la respiración es lenta, el pico puede ser respiratorio.' },
  hfPeakF:    { n:'Frecuencia pico HF', d:'Frecuencia con más potencia dentro de la banda HF. En reposo suele coincidir con la frecuencia respiratoria.', c:'Máximo del espectro en la banda HF', r:'0.2 a 0.3 Hz (12 a 18 respiraciones por minuto)', a:'Si queda en el borde de la banda, es probable que la respiración esté fuera de ella.' },
  // No lineales
  sd1:        { n:'SD1 (Poincaré)', d:'Dispersión perpendicular a la línea de identidad. Mide la variabilidad latido a latido y equivale a RMSSD / √2.', c:'√(½ · media de (RRᵢ₊₁ − RRᵢ)²)', r:'15 a 40 ms como orientación en reposo', a:'Entrega la misma información que RMSSD.' },
  sd2:        { n:'SD2 (Poincaré)', d:'Dispersión a lo largo de la línea de identidad. Mide la variabilidad más lenta del registro.', c:'√(2 · SDNN² − SD1²)', r:'50 a 130 ms como orientación en reposo', a:'Aumenta con tendencias y con la duración del registro.' },
  sd1sd2:     { n:'SD1/SD2', d:'Proporción entre la variabilidad rápida y la lenta. Describe la forma del gráfico de Poincaré.', c:'SD1 / SD2', r:'0.25 a 0.50 como orientación', a:'Valores cercanos a 1 indican una nube redonda, como en series sin estructura o con muchos ectópicos.' },
  sampen:     { n:'SampEn (entropía muestral)', d:'Mide qué tan impredecible es la serie: con qué frecuencia dos tramos parecidos siguen siendo parecidos un latido después.', c:'−ln(A / B), con A y B las coincidencias de largo m + 1 y m', r:'1 a 2 como orientación en adultos sanos', a:'Se calcula con los primeros 500 latidos. Los artefactos y las tendencias la alteran.' },
  apen:       { n:'ApEn (entropía aproximada)', d:'Antecesora de SampEn. Cuenta la coincidencia de cada tramo consigo mismo, lo que la sesga en series cortas.', c:'φ(m) − φ(m + 1)', r:'0.7 a 1.5 como orientación', a:'Se calcula con los primeros 300 latidos. Prefiere SampEn.' },
  alpha1:     { n:'DFA α1 (escala corta)', d:'Describe cómo crece la fluctuación de la serie entre 4 y 16 latidos. Cerca de 0.5 la serie se parece a ruido sin correlación; cerca de 1 tiene correlación fractal.', c:'Pendiente log-log de F(n), n entre 4 y 16', r:'0.75 a 1.25 como orientación en adultos sanos en reposo', a:'Baja al aumentar la intensidad del ejercicio. Los ectópicos la reducen.' },
  alpha2:     { n:'DFA α2 (escala larga)', d:'Lo mismo que α1 entre 16 y 64 latidos.', c:'Pendiente log-log de F(n), n entre 16 y 64', r:'0.85 a 1.35 como orientación', a:'Necesita registros largos para ser estable.' },
  corrDim:    { n:'Dimensión de correlación', d:'Aproximación exploratoria a la complejidad de la serie, calculada con los primeros 200 latidos.', c:'Pendiente log-log de C(r)', r:'Sin valores de referencia', a:'Úsala solo de manera exploratoria.' },
  // Compuestos
  cvi:        { n:'CVI (índice vagal cardíaco)', d:'Logaritmo del producto entre el ancho y el largo del gráfico de Poincaré, tomados como 4 · SD1 y 4 · SD2 (Toichi, 1997).', c:'log₁₀(16 · SD1 · SD2)', r:'3.5 a 5.0 como orientación', a:'Depende de SD1 y SD2, por lo que también refleja la variabilidad lenta.' },
  csi:        { n:'CSI (índice de forma de Poincaré)', d:'Cociente entre los dos ejes del gráfico de Poincaré. Se propuso como índice simpático, pero es el inverso de SD1/SD2 y sube también cuando baja la modulación vagal.', c:'SD2 / SD1', r:'2 a 5 como orientación', a:'No lo interpretes como actividad simpática.' },
  gsi:        { n:'GSI (media geométrica)', d:'Media geométrica de SD1 y SD2. Resume el tamaño de la nube de Poincaré.', c:'√(SD1 · SD2)', r:'30 a 80 ms como orientación', a:'Sirve para comparar sesiones de una misma persona.' },
  stressIndex: { n:'Índice de tensión de Baevsky', d:'Aumenta cuando los intervalos RR se concentran en un rango estrecho y la frecuencia cardíaca sube.', c:'AMo / (2 · Mo · MxDMn), con clases de 50 ms', r:'50 a 150 como orientación en reposo', a:'Describe la forma del histograma. No mide estrés psicológico.' },
  vagusPower: { n:'Proporción de HF', d:'Porcentaje de la potencia total que cae en la banda HF.', c:'HF / potencia total × 100', r:'Depende de la duración del registro', a:'Baja si aumentan VLF o LF, aunque la modulación vagal no cambie.' },
  symPower:   { n:'Proporción de LF', d:'Porcentaje de la potencia total que cae en la banda LF.', c:'LF / potencia total × 100', r:'Depende de la duración del registro', a:'No es un índice de actividad simpática.' },
  dc:         { n:'DC (capacidad de desaceleración)', d:'Promedio de cómo se alarga el intervalo RR alrededor de cada desaceleración. Se asocia a la modulación vagal.', c:'[X(0) + X(1) − X(−1) − X(−2)] / 4, anclado en desaceleraciones', r:'Sobre 4.5 ms en Holter de 24 h (Bauer y cols., 2006)', a:'Los cortes de riesgo de ese estudio son de Holter de 24 h después de un infarto. No se aplican a registros cortos.' },
  ac:         { n:'AC (capacidad de aceleración)', d:'El mismo cálculo que DC, anclado en las aceleraciones.', c:'[X(0) + X(1) − X(−1) − X(−2)] / 4, anclado en aceleraciones', r:'Negativa', a:'En reposo se parece a DC con signo contrario. No mide reserva simpática.' },
};

/** Botón "i" que abre la explicación de una métrica. */
function _miInfo(key) {
  const m = METRIC_INFO[key];
  return m ? `<button type="button" class="mi-info" data-metric="${key}" aria-label="Qué es ${esc(m.n)}">i</button>` : '';
}

// ===== CLEANING METHOD INFO =====
const CLEAN_INFO = {
  threshold: {
    n: 'Filtro por umbral',
    d: 'Quita los intervalos fuera de los límites que definas. Atrapa los errores evidentes del sensor.',
    r: '300 a 2000 ms cubre a la mayoría de los adultos en reposo. En ejercicio intenso revisa el mínimo.',
    pros: 'Simple y transparente. Buen primer paso.',
    cons: 'No detecta ectópicos que caen dentro de los límites.'
  },
  sdFilter: {
    n: 'Filtro por desviación estándar',
    d: 'Quita los intervalos que se alejan de la media más de N desviaciones estándar.',
    r: '2.5 a 3 desviaciones suele ser un punto de partida razonable en reposo.',
    pros: 'Se ajusta a la variabilidad de cada persona.',
    cons: 'Los artefactos inflan la desviación estándar. En protocolos con ejercicio puede quitar latidos normales.'
  },
  diffFilter: {
    n: 'Filtro por diferencias sucesivas',
    d: 'Quita un latido si cambia más que el umbral respecto del anterior.',
    r: '150 a 300 ms en reposo.',
    pros: 'Detecta cambios bruscos, como extrasístoles o latidos perdidos.',
    cons: 'Puede quitar variabilidad normal en personas con RMSSD alto.'
  },
  malik: {
    n: 'Filtro de Malik',
    d: 'Quita un latido si cambia más que un porcentaje del intervalo anterior.',
    r: '20 % es el valor habitual.',
    pros: 'Se ajusta a la frecuencia cardíaca.',
    cons: 'Después de una extrasístole puede marcar también el latido normal que sigue.'
  },
  quotient: {
    n: 'Filtro de cociente',
    d: 'Quita un latido si su cociente con el anterior se aleja de 1 más que la tolerancia.',
    r: '20 % es el valor habitual.',
    pros: 'Se ajusta a la frecuencia cardíaca.',
    cons: 'Da resultados casi iguales al filtro de Malik; basta con usar uno de los dos.'
  },
  interpolation: {
    n: 'Interpolación',
    d: 'Reemplaza los latidos quitados por valores estimados a partir de sus vecinos. Conserva la cantidad de latidos.\n\n• Lineal: recta entre los vecinos.\n• Cúbica: curva suave (Catmull-Rom).\n• Media local: promedio de los vecinos.',
    r: 'Conviene usarla cuando se quitó menos del 5 % de los latidos.',
    pros: 'Mantiene la continuidad temporal, útil para el análisis espectral.',
    cons: 'Agrega datos que no se midieron y tiende a bajar RMSSD. Evítala si los artefactos forman grupos largos.'
  },
  detrend: {
    n: 'Quitar tendencia',
    d: 'Resta la recta que mejor se ajusta a la serie y conserva la media.',
    r: 'Útil cuando hay una deriva lenta y pareja durante el reposo.',
    pros: 'Reduce el efecto de la deriva sobre SDNN y las bandas lentas.',
    cons: 'No corrige cambios curvos. En protocolos con ejercicio borra parte de la respuesta que quieres medir.'
  },
  smooth: {
    n: 'Media móvil',
    d: 'Reemplaza cada latido por el promedio con sus vecinos.',
    r: '1 o 2 latidos a cada lado como máximo.',
    pros: 'Atenúa el ruido de sensores de baja resolución.',
    cons: 'Reduce RMSSD, pNN50 y HF. No la uses si vas a interpretar esas métricas.'
  }
};

// ===== INDEXEDDB MODULE =====
const DB = (() => {
  const DB_NAME = 'HRVStudio', DB_VERSION = 1;
  let db;

  function open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = e => {
        const d = e.target.result;
        if (!d.objectStoreNames.contains('recordings')) {
          const rs = d.createObjectStore('recordings', { keyPath: 'id' });
          rs.createIndex('folderId', 'folderId'); rs.createIndex('created', 'created');
        }
        if (!d.objectStoreNames.contains('folders')) d.createObjectStore('folders', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('tags')) d.createObjectStore('tags', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('settings')) d.createObjectStore('settings', { keyPath: 'key' });
      };
      req.onsuccess = e => { db = e.target.result; resolve(db); };
      req.onerror = () => reject(req.error);
    });
  }

  function tx(store, mode = 'readonly') { return db.transaction(store, mode).objectStore(store); }

  function getAll(store) {
    return new Promise((resolve, reject) => {
      const req = tx(store).getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function get(store, key) {
    return new Promise((resolve, reject) => {
      const req = tx(store).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function put(store, obj) {
    return new Promise((resolve, reject) => {
      const req = tx(store, 'readwrite').put(obj);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function del(store, key) {
    return new Promise((resolve, reject) => {
      const req = tx(store, 'readwrite').delete(key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  async function clearStore(store) {
    return new Promise((resolve, reject) => {
      const req = tx(store, 'readwrite').clear();
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  /** Reemplaza varios almacenes en una sola transacción: si algo falla, no cambia nada. */
  function replaceAll(data) {
    return new Promise((resolve, reject) => {
      const names = Object.keys(data), t = db.transaction(names, 'readwrite');
      t.oncomplete = () => resolve();
      t.onerror = t.onabort = () => reject(t.error || new Error('Transacción cancelada'));
      try {
        for (const n of names) { const st = t.objectStore(n); st.clear(); for (const x of data[n]) st.put(x); }
      } catch (e) { t.abort(); reject(e); }
    });
  }

  return { open, getAll, get, put, del, clearStore, replaceAll };
})();

// ===== MATH UTILITIES =====
const MathUtils = {
  mean: arr => arr.reduce((a, b) => a + b, 0) / arr.length,
  sum: arr => arr.reduce((a, b) => a + b, 0),
  variance: arr => {
    const m = MathUtils.mean(arr);
    return arr.reduce((a, b) => a + (b - m) ** 2, 0) / arr.length;
  },
  stdDev: arr => Math.sqrt(MathUtils.variance(arr)),
  /** Desviación estándar muestral (divide por n − 1). Es la de SDNN, su índice, SDANN y la desviación de la FC. */
  sampleSD: arr => Math.sqrt(MathUtils.variance(arr) * arr.length / (arr.length - 1)),
  median: arr => {
    const s = [...arr].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  },
  linReg: (xs, ys) => {
    const n = xs.length, mx = MathUtils.mean(xs), my = MathUtils.mean(ys);
    let num = 0, den = 0;
    for (let i = 0; i < n; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) ** 2; }
    const slope = den ? num / den : 0;
    return { slope, intercept: my - slope * mx };
  },
  nextPow2: n => Math.pow(2, Math.ceil(Math.log2(n))),
  clamp: (v, lo, hi) => Math.min(Math.max(v, lo), hi),
  fmt: (v, d = 2) => v == null || isNaN(v) ? '—' : v.toFixed(d),
  fmtHz: v => v == null ? '—' : (v < 0.01 ? (v * 1000).toFixed(2) + ' mHz' : v.toFixed(4) + ' Hz')
};

// ===== FFT =====
const FFT = {
  transform(signal) {
    const n = signal.length;
    const size = MathUtils.nextPow2(n);
    const re = new Float64Array(size);
    const im = new Float64Array(size);
    for (let i = 0; i < n; i++) {
      re[i] = signal[i] * (0.5 * (1 - Math.cos(2 * Math.PI * i / (n - 1)))); // Hann
    }
    // Cooley-Tukey
    for (let i = 1, j = 0; i < size; i++) {
      let bit = size >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
    }
    for (let len = 2; len <= size; len <<= 1) {
      const ang = -2 * Math.PI / len;
      const wRe = Math.cos(ang), wIm = Math.sin(ang);
      for (let i = 0; i < size; i += len) {
        let cRe = 1, cIm = 0;
        for (let j = 0; j < len >> 1; j++) {
          const uR = re[i+j], uI = im[i+j];
          const vR = re[i+j+(len>>1)] * cRe - im[i+j+(len>>1)] * cIm;
          const vI = re[i+j+(len>>1)] * cIm + im[i+j+(len>>1)] * cRe;
          re[i+j] = uR + vR; im[i+j] = uI + vI;
          re[i+j+(len>>1)] = uR - vR; im[i+j+(len>>1)] = uI - vI;
          const nr = cRe * wRe - cIm * wIm;
          cIm = cRe * wIm + cIm * wRe; cRe = nr;
        }
      }
    }
    const power = new Array(size >> 1);
    for (let i = 0; i <= size >> 1; i++) power[i] = (re[i] ** 2 + im[i] ** 2) / (n * n);
    return { power, size };
  },

  resample(rrMs, fs = 4) {
    const times = [0];
    for (const r of rrMs) times.push(times[times.length - 1] + r);
    const total = times[times.length - 1];
    const dt = 1000 / fs;
    const out = [];
    for (let t = 0; t < total - dt; t += dt) {
      let j = 0;
      while (j < times.length - 2 && times[j + 1] <= t) j++;
      const alpha = (t - times[j]) / (times[j + 1] - times[j]);
      out.push(rrMs[j] + alpha * (rrMs[j + 1] - rrMs[j]));
    }
    return out;
  }
};

// ===== LOMB-SCARGLE PERIODOGRAM =====
// Works directly on unevenly-sampled RR intervals — no resampling required.
const LombScargle = {
  /**
   * One-sided PSD in ms²/Hz, Parseval-normalized (∑PSD·df ≈ variance).
   * @param {number[]} rrMs  RR intervals in ms
   * @param {object}   s     settings (vlfMin, hfMax, …)
   */
  compute(rrMs, s = state.settings) {
    const n = rrMs.length;
    if (n < 30) return null;

    // Cumulative time axis in seconds
    const t = new Float64Array(n);
    for (let i = 1; i < n; i++) t[i] = t[i - 1] + rrMs[i - 1] / 1000;

    const mean = MathUtils.mean(rrMs);
    const y    = rrMs.map(v => v - mean);
    const variance = MathUtils.variance(rrMs);
    if (variance < 0.1) return null;

    const freqMin = s.vlfMin  || 0.003;
    const freqMax = (s.hfMax  || 0.4) + 0.06;
    const nFreqs  = 800;                       // resolution vs speed balance
    const df      = (freqMax - freqMin) / (nFreqs - 1);

    const freqs = new Array(nFreqs);
    const raw   = new Float64Array(nFreqs);

    for (let fi = 0; fi < nFreqs; fi++) {
      const f     = freqMin + fi * df;
      const omega = 2 * Math.PI * f;
      freqs[fi]   = f;
      let re = 0, im = 0;
      for (let i = 0; i < n; i++) {
        const phi = omega * t[i];
        re +=  y[i] * Math.cos(phi);
        im -=  y[i] * Math.sin(phi);
      }
      raw[fi] = re * re + im * im;             // |NDFT(f)|²
    }

    // Parseval normalization: scale so ∑psd·df = variance
    let rawSum = 0;
    for (let fi = 0; fi < nFreqs; fi++) rawSum += raw[fi];
    const scale = rawSum > 0 ? variance / (rawSum * df) : 1;
    const psd   = Array.from(raw, v => v * scale);

    return { freqs, psd, df };
  },

  bandPower(freqs, psd, fLo, fHi) {
    const df = freqs.length > 1 ? freqs[1] - freqs[0] : 0.001;
    let sum = 0;
    for (let i = 0; i < freqs.length; i++) {
      if (freqs[i] >= fLo && freqs[i] < fHi) sum += psd[i];
    }
    return sum * df;
  },

  peakFreq(freqs, psd, fLo, fHi) {
    let maxP = -Infinity, peak = 0;
    for (let i = 0; i < freqs.length; i++) {
      if (freqs[i] >= fLo && freqs[i] < fHi && psd[i] > maxP) {
        maxP = psd[i]; peak = freqs[i];
      }
    }
    return peak;
  }
};

// ===== HRV ENGINE =====
const HRV = {
  // Convert raw data to ms
  normalize(rr) {
    if (!rr || rr.length < 10) return null;
    const arr = rr.filter(v => isFinite(v) && v > 0);
    const median = MathUtils.median(arr);
    // Auto-detect unit: if median < 5, it's in seconds
    const factor = median < 5 ? 1000 : 1;
    return arr.map(v => v * factor);
  },

  timeDomain(rrMs) {
    const n = rrMs.length;
    if (n < 5) return null;
    const mean = MathUtils.mean(rrMs);
    const sdnn = MathUtils.sampleSD(rrMs);
    const diffs = [];
    for (let i = 1; i < n; i++) diffs.push(Math.abs(rrMs[i] - rrMs[i - 1]));
    const rmssd = Math.sqrt(MathUtils.mean(diffs.map(d => d * d)));
    const nn50 = diffs.filter(d => d > 50).length;
    const pnn50 = (nn50 / diffs.length) * 100;
    const nn20 = diffs.filter(d => d > 20).length;
    const pnn20 = (nn20 / diffs.length) * 100;
    const meanHR = 60000 / mean;
    const hr = rrMs.map(r => 60000 / r);
    const sdHR = MathUtils.sampleSD(hr);
    const minHR = minOf(hr), maxHR = maxOf(hr);
    const cv = (sdnn / mean) * 100;

    // Geometric
    const binW = 8; // ms bin width
    const minR = minOf(rrMs), maxR = maxOf(rrMs);
    const bins = {};
    for (const r of rrMs) {
      const b = Math.floor((r - minR) / binW);
      bins[b] = (bins[b] || 0) + 1;
    }
    const peak = maxOf(Object.values(bins));
    const triIndex = n / peak;
    const rrRange = maxR - minR;

    // SDANN / SDNNi (approximate for short recordings)
    let sdann = null, sdnni = null;
    const segLen = 5 * 60 * 1000; // 5 min in ms
    const totalTime = MathUtils.sum(rrMs);
    if (totalTime >= segLen * 2) {
      const segs = [];
      let t = 0, segStart = 0;
      let seg = [];
      for (let i = 0; i < n; i++) {
        t += rrMs[i];
        seg.push(rrMs[i]);
        if (t - segStart >= segLen) {
          segs.push(seg); seg = []; segStart = t;
        }
      }
      if (segs.length >= 2) {
        const segMeans = segs.map(s => MathUtils.mean(s));
        const segSDs = segs.map(s => MathUtils.sampleSD(s));
        sdann = MathUtils.sampleSD(segMeans);
        sdnni = MathUtils.mean(segSDs);
      }
    }

    // Min/Max RR
    const minRR = minOf(rrMs), maxRR = maxOf(rrMs);
    const medianRR = MathUtils.median(rrMs);

    return {
      n, mean: Math.round(mean * 10) / 10,
      sdnn: Math.round(sdnn * 10) / 10,
      rmssd: Math.round(rmssd * 10) / 10,
      nn50, pnn50: Math.round(pnn50 * 10) / 10,
      nn20, pnn20: Math.round(pnn20 * 10) / 10,
      meanHR: Math.round(meanHR * 10) / 10,
      sdHR: Math.round(sdHR * 10) / 10,
      minHR: Math.round(minHR * 10) / 10,
      maxHR: Math.round(maxHR * 10) / 10,
      cv: Math.round(cv * 100) / 100,
      triIndex: Math.round(triIndex * 10) / 10,
      minRR: Math.round(minRR), maxRR: Math.round(maxRR),
      medianRR: Math.round(medianRR),
      rrRange: Math.round(rrRange),
      sdann: sdann ? Math.round(sdann * 10) / 10 : null,
      sdnni: sdnni ? Math.round(sdnni * 10) / 10 : null,
      totalDuration: Math.round(totalTime / 1000)
    };
  },

  // REEMPLAZAR todo el método frequencyDomain por este:
  frequencyDomain(rrMs, settings = state.settings) {
    const { vlfMin, vlfMax, lfMin, lfMax, hfMin, hfMax } = settings;
    if (!rrMs || rrMs.length < 30) return null;
    try {
      const ls = LombScargle.compute(rrMs, settings);
      if (!ls) return null;
      const { freqs, psd } = ls;
  
      const vlf   = LombScargle.bandPower(freqs, psd, vlfMin, vlfMax);
      const lf    = LombScargle.bandPower(freqs, psd, lfMin,  lfMax);
      const hf    = LombScargle.bandPower(freqs, psd, hfMin,  hfMax);
      const total = vlf + lf + hf;
  
      const lfNorm  = (lf + hf) > 0 ? lf / (lf + hf) * 100 : 0;
      const hfNorm  = (lf + hf) > 0 ? hf / (lf + hf) * 100 : 0;
      const lfhf    = hf > 0 ? lf / hf : null;
      const lfPeakF = LombScargle.peakFreq(freqs, psd, lfMin, lfMax);
      const hfPeakF = LombScargle.peakFreq(freqs, psd, hfMin, hfMax);
  
      return {
        vlf: Math.round(vlf), lf: Math.round(lf), hf: Math.round(hf),
        total: Math.round(total),
        lfNorm: Math.round(lfNorm * 10) / 10,
        hfNorm: Math.round(hfNorm * 10) / 10,
        lfhf:   lfhf != null ? Math.round(lfhf * 100) / 100 : null,
        lfPeakF: Math.round(lfPeakF * 1000) / 1000,
        hfPeakF: Math.round(hfPeakF * 1000) / 1000,
        psdFreqs: freqs, psdPow: psd   // field names kept for chart compatibility
      };
    } catch(e) { console.warn('FreqDomain LS error:', e); return null; }
  },

  nonLinear(rrMs) {
    const n = rrMs.length;
    if (n < 20) return null;

    // Poincaré (SD1, SD2)
    const sd1sq = [], sd2sq = [];
    for (let i = 0; i < n - 1; i++) {
      const x = rrMs[i], y = rrMs[i + 1];
      sd1sq.push(((y - x) ** 2) / 2);
      sd2sq.push(((y + x - 2 * MathUtils.mean(rrMs)) ** 2) / 2);
    }
    const sd1 = Math.sqrt(MathUtils.mean(sd1sq));
    const sd2 = Math.sqrt(MathUtils.mean(sd2sq));

    // ApEn (fast approximation, m=2)
    const sampN = Math.min(n, 500);
    const subRR = rrMs.slice(0, sampN);
    const m = state.settings.sampEnM;
    const r = state.settings.sampEnR * MathUtils.stdDev(subRR);
    const sampen = this._sampleEntropy(subRR, m, r);
    const apen = this._approxEntropy(subRR.slice(0, Math.min(300, sampN)), m, r);

    // DFA
    let alpha1 = null, alpha2 = null;
    if (n >= 30) {
      const dfaRes = this._dfa(rrMs);
      alpha1 = dfaRes.alpha1; alpha2 = dfaRes.alpha2;
    }

    // Return map (2nd order Poincaré)
    const poincare = [];
    for (let i = 0; i < Math.min(n - 1, 1000); i++) poincare.push([rrMs[i], rrMs[i + 1]]);

    // Recurrence Rate (approx)
    const corrDim = this._corrDim(subRR.slice(0, 200), r);

    return {
      sd1: Math.round(sd1 * 10) / 10,
      sd2: Math.round(sd2 * 10) / 10,
      sd1sd2: Math.round((sd1 / sd2) * 1000) / 1000,
      sampen: sampen != null ? Math.round(sampen * 1000) / 1000 : null,
      apen: apen != null ? Math.round(apen * 1000) / 1000 : null,
      alpha1: alpha1 ? Math.round(alpha1 * 1000) / 1000 : null,
      alpha2: alpha2 ? Math.round(alpha2 * 1000) / 1000 : null,
      corrDim: corrDim ? Math.round(corrDim * 100) / 100 : null,
      poincare
    };
  },

  /** CVI de Toichi (1997): log10(L · T), con L = 4 · SD2 y T = 4 · SD1. */
  cvi: nl => Math.round(Math.log10(16 * nl.sd1 * nl.sd2) * 1000) / 1000,

  /** Lleva a las fórmulas actuales (SDNN, SDANN, desviación de la FC y CVI) un análisis guardado antes de la versión 1.1.7. */
  updateSaved(an, rr) {
    if (!an?.td || !rr) return;
    const td = this.timeDomain(rr);
    if (td) Object.assign(an.td, { sdnn: td.sdnn, cv: td.cv, sdnni: td.sdnni, sdann: td.sdann, sdHR: td.sdHR });
    if (an.comp && an.nl?.sd1 > 0 && an.nl?.sd2 > 0) an.comp.cvi = this.cvi(an.nl);
  },

  composite(td, fd, nl, rrMs = null) {
    if (!td) return null;
    const res = {};

    // ── Stress Index (Baevsky) — proper formula ──────────────────────────────
    // SI = AMo / (2 × MxDMn × Mo)
    // AMo: % of beats in the modal 50ms class
    // Mo : center of that class in seconds (mode)
    // MxDMn: (maxRR − minRR) in seconds (variation range)
    if (rrMs && rrMs.length > 10) {
      const SI_BW  = 50; // 50 ms bin width (Baevsky standard)
      const si_bins = {};
      for (const r of rrMs) {
        const b = Math.floor(r / SI_BW) * SI_BW;
        si_bins[b] = (si_bins[b] || 0) + 1;
      }
      const si_top = Object.entries(si_bins).sort(([, a], [, b]) => b - a)[0];
      if (si_top) {
        const Mo     = (parseInt(si_top[0]) + SI_BW / 2) / 1000;   // seconds
        const AMo    = (si_top[1] / rrMs.length) * 100;             // %
        const MxDMn  = (maxOf(rrMs) - minOf(rrMs)) / 1000; // seconds
        res.stressIndex = (MxDMn > 0.001 && Mo > 0)
          ? Math.round(AMo / (2 * MxDMn * Mo) * 100) / 100
          : null;
      }
    }

    // ── Poincaré-based indices (CVI, CSI, GSI) ───────────────────────────────
    if (nl && nl.sd1 > 0 && nl.sd2 > 0) {
      res.cvi = this.cvi(nl);
      res.csi = Math.round((nl.sd2 / nl.sd1) * 100) / 100;
      res.gsi = Math.round(Math.sqrt(nl.sd1 * nl.sd2) * 10) / 10;
    }

    // ── Spectral autonomic balance ────────────────────────────────────────────
    if (fd && fd.total > 0) {
      res.vagusPower = Math.round(fd.hf / fd.total * 100 * 10) / 10;
      res.symPower   = Math.round(fd.lf  / fd.total * 100 * 10) / 10;
    }

    // ── DC / AC via PRSA (proper Phase-Rectified Signal Averaging) ───────────
    // Bauer et al. 2006 — requires ≥ 120 beats
    if (rrMs && rrMs.length >= 120) {
      const prsa = NonStationary.prsa(rrMs);
      if (prsa) { res.dc = prsa.DC; res.ac = prsa.AC; }
    }

    return res;
  },

  _sampleEntropy(data, m, r) {
    const n = data.length;
    if (n < m + 2) return null;
    let A = 0, B = 0;
    for (let i = 0; i < n - m - 1; i++) {
      for (let j = i + 1; j < n - m; j++) {
        let matchM = true;
        for (let k = 0; k < m; k++) if (Math.abs(data[i+k] - data[j+k]) > r) { matchM = false; break; }
        if (matchM) { B++; if (Math.abs(data[i+m] - data[j+m]) <= r) A++; }
      }
    }
    return B === 0 ? NaN : -Math.log(A / B);
  },

  _approxEntropy(data, m, r) {
    const n = data.length;
    if (n < m + 1) return null;
    function phi(m) {
      let sum = 0;
      for (let i = 0; i < n - m + 1; i++) {
        let cnt = 0;
        for (let j = 0; j < n - m + 1; j++) {
          let match = true;
          for (let k = 0; k < m; k++) if (Math.abs(data[i+k] - data[j+k]) > r) { match = false; break; }
          if (match) cnt++;
        }
        sum += Math.log(cnt / (n - m + 1));
      }
      return sum / (n - m + 1);
    }
    try { return phi(m) - phi(m + 1); } catch { return null; }
  },

  _dfa(data) {
    const n = data.length;
    const mean = MathUtils.mean(data);
    const y = new Array(n);
    let cs = 0;
    for (let i = 0; i < n; i++) { cs += data[i] - mean; y[i] = cs; }

    const getAlpha = (minN, maxN) => {
      const scales = [], flucs = [];
      for (let ns = minN; ns <= maxN; ns = Math.round(ns * 1.25) || ns + 1) {
        if (ns < 4 || ns > n - 1) continue;
        const segs = Math.floor(n / ns);
        if (segs < 2) continue;
        let F2 = 0;
        for (let s = 0; s < segs; s++) {
          const ys = y.slice(s * ns, (s + 1) * ns);
          const xs = Array.from({ length: ns }, (_, i) => i);
          const { slope, intercept } = MathUtils.linReg(xs, ys);
          for (let i = 0; i < ns; i++) F2 += (ys[i] - (slope * i + intercept)) ** 2;
        }
        const F = Math.sqrt(F2 / (segs * ns));
        if (F > 0) { scales.push(Math.log10(ns)); flucs.push(Math.log10(F)); }
      }
      if (scales.length < 3) return null;
      return MathUtils.linReg(scales, flucs).slope;
    };

    return {
      alpha1: getAlpha(4, Math.min(16, Math.floor(n / 4))),
      alpha2: n >= 64 ? getAlpha(16, Math.min(64, Math.floor(n / 4))) : null
    };
  },

  /**
   * Correlation Dimension D2 — Grassberger & Procaccia (1983).
   * Computes C(r) at 5 scales from 0.1σ to 2σ, then fits log C(r) vs log r.
   * D2 = slope of the scaling region (linear regime of the log-log plot).
   */
  _corrDim(data, _unused) {
    const n  = data.length;
    if (n < 20) return null;
    const sd = MathUtils.stdDev(data) || 1;
    // Five scales spanning the typical scaling region of HRV data
    const scales = [0.1, 0.3, 0.6, 1.0, 1.5, 2.0].map(k => k * sd);
    const logR = [], logC = [];
    for (const r of scales) {
      let C = 0;
      const N2 = n * (n - 1);        // total ordered pairs (i≠j)
      for (let i = 0; i < n; i++)
        for (let j = 0; j < n; j++)
          if (i !== j && Math.abs(data[i] - data[j]) < r) C++;
      const cr = C / N2;
      if (cr > 0 && cr < 1) { logR.push(Math.log(r)); logC.push(Math.log(cr)); }
    }
    if (logR.length < 3) return null;
    return Math.max(0, MathUtils.linReg(logR, logC).slope);
  },

  fullAnalysis(rrRaw) {
    const rrMs = this.normalize(rrRaw);
    if (!rrMs) return null;
    const td = this.timeDomain(rrMs);
    const fd = this.frequencyDomain(rrMs);
    const nl = this.nonLinear(rrMs);
    const comp = this.composite(td, fd, nl, rrMs);
    return { rrMs, td, fd, nl, comp };
  }
};

// ===== PARSER =====
const Parse = {
  /** Lee un número; acepta coma decimal cuando la coma no separa columnas. */
  num(cell, sep) {
    const t = String(cell ?? '').trim().replace(/^"|"$/g, '');
    return parseFloat(sep === ',' ? t : t.replace(',', '.'));
  },

  detect(text) {
    const allLines = text.split('\n');
    // Separate comment metadata from data lines
    const commentMeta = {};
    const lines = [];
    for (const l of allLines) {
      const t = l.trim();
      if (!t) continue;
      if (t.startsWith('#')) {
        const body = t.slice(1).trim();
        const ci   = body.indexOf(':');
        if (ci > 0) commentMeta[body.slice(0, ci).trim()] = body.slice(ci + 1).trim();
      } else {
        lines.push(t);
      }
    }
    if (!lines.length) return null;

    const first  = lines[0];
    // Una sola columna con coma decimal ("0,853") no es un CSV de dos columnas.
    // La parte entera de 0 a 2 la distingue de un índice seguido del RR ("1,853", "2,861", "3,840").
    const head = lines.slice(0, 40).filter(l => /\d/.test(l));
    const decimalComma = head.length >= 4 && head.every(l => /^[0-2],\d+$/.test(l));
    const hasDelim = !decimalComma && (first.includes(',') || first.includes(';') || first.includes('\t'));

    if (hasDelim) {
      const sep  = first.includes('\t') ? '\t' : first.includes(';') ? ';' : ',';
      const cols = first.split(sep).map(h => h.trim().replace(/^"|"$/g, ''));
      // Header if ANY cell is non-numeric
      const isHeader = cols.some(c => isNaN(parseFloat(c)));

      if (isHeader) {
        const rrIdx = cols.findIndex(h => {
          const hl = h.toLowerCase();
          return hl.includes('rr') || hl.includes('r-r') || hl.includes('nn') ||
                 hl.includes('ibi') || hl.includes('interval');
        });
        const timeIdx = cols.findIndex(h => {
          const hl = h.toLowerCase();
          return hl.includes('time') || hl.includes('stamp') ||
                 hl === 'ms' || hl === 's';
        });
        return {
          format: 'csv-header', sep,
          rrIdx:   rrIdx   >= 0 ? rrIdx   : 0,
          timeIdx: timeIdx >= 0 ? timeIdx : -1,
          header:  cols, commentMeta, lines
        };
      }
      return { format: 'csv-noheader', sep, commentMeta, lines };
    }
    return { format: 'txt-plain', commentMeta, lines };
  },

  parse(text, detected, rrColIdx = null) {
    const lines  = detected.lines || text.trim().split('\n')
                     .filter(l => l.trim() && !l.trim().startsWith('#'));
    const values = [];
    const useIdx = rrColIdx !== null ? rrColIdx : (detected.rrIdx ?? 0);

    if (detected.format === 'csv-header') {
      for (let i = 1; i < lines.length; i++) {
        const cols = lines[i].split(detected.sep).map(c => c.trim().replace(/^"|"$/g, ''));
        const v    = this.num(cols[useIdx], detected.sep);
        if (!isNaN(v) && v > 0) values.push(v);
      }
    } else if (detected.format === 'csv-noheader') {
      for (const line of lines) {
        const cols = line.split(detected.sep)
                        .map(c => this.num(c, detected.sep))
                        .filter(v => !isNaN(v) && v > 0);
        if (cols.length) values.push(cols[Math.min(useIdx, cols.length - 1)]);
      }
    } else {
      for (const line of lines) {
        const v = parseFloat(line.replace(',', '.'));
        if (!isNaN(v) && v > 0) values.push(v);
      }
    }
    return values;
  },

  /** Returns first nRows data rows as arrays of strings (for column preview). */
  getPreviewRows(detected, nRows = 6) {
    if (!detected.lines) return [];
    const start = detected.format === 'csv-header' ? 1 : 0;
    return detected.lines
      .slice(start, start + nRows)
      .map(l => l.split(detected.sep).map(c => c.trim().replace(/^"|"$/g, '') || '—'));
  }
};

// ===== CHARTS MODULE =====
const Charts = {
  destroyAll() {
    for (const key in state.charts) {
      try { state.charts[key].destroy(); } catch {}
    }
    state.charts = {};
  },

  destroyChart(id) {
    if (state.charts[id]) { try { state.charts[id].destroy(); } catch {} delete state.charts[id]; }
  },

  getCtx(id) {
    const canvas = document.getElementById(id);
    if (!canvas) return null;
    return canvas.getContext('2d');
  },

  accent: () => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#00C2D4',
  secondary: () => getComputedStyle(document.documentElement).getPropertyValue('--secondary').trim() || '#FFA020',
  textDim: () => getComputedStyle(document.documentElement).getPropertyValue('--text-dim').trim() || '#7A8FAE',
  border: () => getComputedStyle(document.documentElement).getPropertyValue('--border').trim() || '#1C2840',

  /** Ajusta el lienzo a la densidad de la pantalla y devuelve un contexto en píxeles CSS. */
  fit(canvas, W, H) {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    return ctx;
  },

  /** Traza la serie. Con más puntos que píxeles une el mínimo y el máximo de cada columna,
   *  para que ningún latido anómalo desaparezca del dibujo. */
  trace(ctx, rr, toX, toY, plotW, skip = null) {
    const n = rr.length;
    ctx.beginPath();
    if (n > plotW * 3) {
      const per = n / plotW;
      let pen = false;
      for (let c = 0; c < plotW; c++) {
        const a = Math.floor(c * per), b = Math.min(n, Math.floor((c + 1) * per) + 1);
        let lo = -1, hi = -1;
        for (let i = a; i < b; i++) {
          if (skip && skip.has(i)) continue;
          if (lo < 0 || rr[i] < rr[lo]) lo = i;
          if (hi < 0 || rr[i] > rr[hi]) hi = i;
        }
        if (lo < 0) { pen = false; continue; }
        for (const i of lo < hi ? [lo, hi] : [hi, lo]) {
          if (pen) ctx.lineTo(toX(i), toY(rr[i])); else { ctx.moveTo(toX(i), toY(rr[i])); pen = true; }
        }
      }
    } else {
      let pen = false;
      for (let i = 0; i < n; i++) {
        if (skip && skip.has(i)) { pen = false; continue; }
        if (pen) ctx.lineTo(toX(i), toY(rr[i])); else { ctx.moveTo(toX(i), toY(rr[i])); pen = true; }
      }
    }
    ctx.stroke();
  },

  /** Returns a font size scaled to the current viewport width.
   *  @param {number} base  – intended size on desktop (≥ 768px)
   *  @param {number} [min] – floor for very narrow screens (default base-3)
   */
  rfs(base, min) {
    const w = window.innerWidth;
    if (w >= 768) return base;
    if (w >= 480) return Math.max(min ?? base - 3, base - 2);
    if (w >= 380) return Math.max(min ?? base - 3, base - 3);
    return Math.max(min ?? base - 4, base - 4);
  },

  baseOptions() {
    const tickSz  = this.rfs(11, 10);
    const titleSz = this.rfs(12, 11);
    const bodySz  = this.rfs(12, 11);
    return {
      responsive: true, maintainAspectRatio: false,
      ...(REDUCED_MOTION ? { animation: false } : {}),
      plugins: { legend: { display: false }, tooltip: { enabled: true,
        backgroundColor: '#0C0F1C', borderColor: '#1C2840', borderWidth: 1,
        titleColor: '#DCE6F5', bodyColor: '#7A8FAE', padding: 6,
        titleFont: { family: 'Outfit', size: titleSz },
        bodyFont:  { family: 'JetBrains Mono', size: bodySz }
      }},
      scales: {
        x: { grid: { color: this.border(), lineWidth: 0.5 },
          ticks: { color: this.textDim(), font: { family: 'JetBrains Mono', size: tickSz },
            maxRotation: 0 } },
        y: { grid: { color: this.border(), lineWidth: 0.5 },
          ticks: { color: this.textDim(), font: { family: 'JetBrains Mono', size: tickSz } } }
      }
    };
  },

  /** Marcas redondas entre dos valores (1, 2, 2.5 o 5 por potencia de diez). */
  ticks(lo, hi, want = 4) {
    const raw = (hi - lo) / want, p = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].find(k => k * p >= raw) * p;
    const out = [];
    for (let k = Math.ceil(lo / step); k * step <= hi + step * 1e-9; k++) out.push(+(k * step).toFixed(6));
    return out;
  },
  /** Igual, para el número de latido: empieza en 1. */
  beatTicks(n, want = 5) { return [1, ...this.ticks(1, n, want).filter(b => b > n * 0.06)]; },

  /** Cuenta los valores en intervalos de ancho fijo, de menor a mayor. */
  histogram(values, width) {
    const first = Math.floor(minOf(values) / width), last = Math.floor(maxOf(values) / width);
    const counts = new Array(last - first + 1).fill(0);
    for (const v of values) counts[Math.floor(v / width) - first]++;
    return { labels: counts.map((_, i) => String((first + i) * width)), counts };
  },

  renderPoincare(rrMs, td) {
    const canvas = document.getElementById('poincareCanvas');
    if (!canvas) return;
    const W = canvas.offsetWidth || 280, H = canvas.offsetHeight || 280;
    const ctx = this.fit(canvas, W, H);
    // Mismo largo en los dos ejes: la forma de la nube es lo que se interpreta
    const padL = 48, padB = 36, side = Math.min(W - padL - 12, H - padB - 10);
    const x0 = padL + (W - padL - 12 - side) / 2, y0 = H - padB;
    const minV = minOf(rrMs) * 0.97, maxV = maxOf(rrMs) * 1.03;
    const scale = v => x0 + ((v - minV) / (maxV - minV)) * side;
    const scaleY = v => y0 - ((v - minV) / (maxV - minV)) * side;
    // Background
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--card').trim();
    ctx.fillRect(0, 0, W, H);
    // Axes
    ctx.strokeStyle = this.border(); ctx.lineWidth = 0.5;
    const marks = this.ticks(minV, maxV, 3);
    ctx.beginPath();
    for (const v of marks) {
      ctx.moveTo(scale(v), y0 - side); ctx.lineTo(scale(v), y0);
      ctx.moveTo(x0, scaleY(v)); ctx.lineTo(x0 + side, scaleY(v));
    }
    ctx.moveTo(x0, y0 - side); ctx.lineTo(x0, y0); ctx.lineTo(x0 + side, y0);
    ctx.stroke();
    // Identity line
    ctx.strokeStyle = 'rgba(255,160,32,0.3)'; ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(scale(minV), scaleY(minV)); ctx.lineTo(scale(maxV), scaleY(maxV)); ctx.stroke();
    ctx.setLineDash([]);
    // Elipse con semiejes SD1 y SD2, calculada en milisegundos para que sirva con cualquier proporción
    if (td && rrMs.length > 2) {
      const n = rrMs.length - 1;
      let a = 0, b = 0, d2 = 0;
      for (let i = 0; i < n; i++) { a += rrMs[i]; b += rrMs[i + 1]; d2 += (rrMs[i + 1] - rrMs[i]) ** 2; }
      const mx = a / n, my = b / n;
      const sd1 = Math.sqrt(d2 / n / 2);
      const sd2 = Math.sqrt(Math.max(0, 2 * MathUtils.variance(rrMs) - sd1 * sd1));
      ctx.strokeStyle = this.secondary(); ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let k = 0; k <= 72; k++) {
        const t = k / 72 * 2 * Math.PI, u = sd2 * Math.cos(t), v = sd1 * Math.sin(t);
        const x = scale(mx + (u - v) / Math.SQRT2), y = scaleY(my + (u + v) / Math.SQRT2);
        k ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      }
      ctx.stroke();
    }
    // Points
    const pts = rrMs.length - 1, stride = Math.max(1, Math.ceil(pts / 6000));
    ctx.fillStyle = this.accent() + '88';
    for (let i = 0; i < pts; i += stride) {
      const x = scale(rrMs[i]), y = scaleY(rrMs[i + 1]);
      ctx.beginPath(); ctx.arc(x, y, pts > 1500 ? 1.3 : 2, 0, 2 * Math.PI); ctx.fill();
    }
    // Labels
    ctx.fillStyle = this.textDim(); ctx.font = '11px JetBrains Mono';
    ctx.textAlign = 'right';
    for (const v of marks) ctx.fillText(v, x0 - 5, scaleY(v) + 4);
    ctx.textAlign = 'center';
    for (const v of marks) ctx.fillText(v, scale(v), y0 + 14);
    ctx.fillText('RR n (ms)', x0 + side / 2, H - 5);
    ctx.save(); ctx.translate(x0 - 38, y0 - side / 2); ctx.rotate(-Math.PI / 2);
    ctx.fillText('RR n+1 (ms)', 0, 0); ctx.restore();
    ctx.textAlign = 'left';
  },

  /** Posición de 0.05, 0.10, 0.15 Hz… en la lista de frecuencias. */
  hzTicks(freqs) {
    const out = [];
    for (let i = 1; i < freqs.length; i++) if (Math.floor(freqs[i] / 0.05 + 1e-9) > Math.floor(freqs[i - 1] / 0.05 + 1e-9)) out.push({ value: i });
    return out;
  },
  togglePSDScale() { state.psdFull = !state.psdFull; App._redrawAnalysis(); },

  renderPSD(fd, rrMs) {
    this.destroyChart('psdChart');
    const ctx = this.getCtx('psdChart');
    if (!ctx) return;
    // Always compute fresh (avoids stale/missing stored arrays; fixes full-recording spectral issue)
    const src = rrMs || state.currentRecording?.cleanRR || state.currentRecording?.rrMs;
    if (!src || src.length < 30) return;
    const ls = LombScargle.compute(src, state.settings);
    if (!ls) return;
    const { freqs, psd: power } = ls, s = state.settings;
    // En registros con tendencia la VLF es cientos de veces mayor y aplasta LF y HF:
    // la escala sigue a LF y HF, y un botón muestra la potencia completa.
    let top = 0, all = 0;
    freqs.forEach((f, i) => { if (power[i] > all) all = power[i]; if (f >= s.lfMin && power[i] > top) top = power[i]; });
    const cropped = top > 0 && all > top * 3;
    const btn = document.getElementById('psdScaleBtn');
    if (btn) {
      btn.hidden = !cropped;
      btn.textContent = state.psdFull ? 'Ajustar a LF y HF' : 'Ver VLF completa';
    }
    const bgColors = freqs.map(f => {
      if (f >= state.settings.vlfMin && f < state.settings.vlfMax) return 'rgba(100,136,255,0.6)';
      if (f >= state.settings.lfMin && f < state.settings.lfMax) return 'rgba(255,160,32,0.8)';
      if (f >= state.settings.hfMin && f < state.settings.hfMax) return 'rgba(0,178,198,0.8)';
      return 'rgba(60,80,100,0.1)';
    });
    state.charts.psdChart = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: freqs.map(f => f.toFixed(3)),
        datasets: [{
          data: power, backgroundColor: bgColors,
          borderColor: 'transparent', borderWidth: 0, barPercentage: 1.2, categoryPercentage: 1
        }]
      },
      options: {
        ...this.baseOptions(),
        plugins: { ...this.baseOptions().plugins,
          tooltip: { callbacks: {
            title: ([{dataIndex}]) => `${freqs[dataIndex].toFixed(4)} Hz`,
            label: ({raw}) => `${raw.toFixed(0)} ms²/Hz`
          }}
        },
        scales: {
          x: { ...this.baseOptions().scales.x, title: { display: true, text: 'Frecuencia (Hz)', color: this.textDim(), font: { size: 11 } },
            ticks: { ...this.baseOptions().scales.x.ticks, autoSkip: false, callback: v => (Math.round(freqs[v] / 0.05) * 0.05).toFixed(2) },
            afterBuildTicks: axis => { axis.ticks = this.hzTicks(freqs); } },
          y: { ...this.baseOptions().scales.y, ...(cropped && !state.psdFull ? { max: top * 1.1 } : {}),
            ticks: { ...this.baseOptions().scales.y.ticks, maxTicksLimit: 6, callback: v => cropped && !state.psdFull && v > top * 1.09 ? '' : Number(v).toLocaleString('es-CL') },
            title: { display: true, text: 'Potencia (ms²/Hz)', color: this.textDim(), font: { size: 11 } } }
        }
      }
    });
  },

  renderHistogram(rrMs) {
    this.destroyChart('histChart');
    const ctx = this.getCtx('histChart');
    if (!ctx) return;
    const binW = 20;
    const { labels, counts } = this.histogram(rrMs, binW);
    const accent = this.accent();
    state.charts.histChart = new Chart(ctx, {
      type: 'bar',
      data: {
        labels,
        datasets: [{ data: counts, backgroundColor: accent + 'AA', borderColor: accent, borderWidth: 1, barPercentage: 0.95, categoryPercentage: 1 }]
      },
      options: {
        ...this.baseOptions(),
        scales: {
          x: { ...this.baseOptions().scales.x, title: { display: true, text: 'RR (ms)', color: this.textDim(), font: { size: 11 } },
            ticks: { maxTicksLimit: 10, ...this.baseOptions().scales.x.ticks } },
          y: { ...this.baseOptions().scales.y, title: { display: true, text: 'Latidos', color: this.textDim(), font: { size: 11 } } }
        }
      }
    });
  },

  renderDiffHist(rrMs) {
    this.destroyChart('diffHistChart');
    const ctx = this.getCtx('diffHistChart');
    if (!ctx) return;
    const diffs = [];
    for (let i = 1; i < rrMs.length; i++) diffs.push(rrMs[i] - rrMs[i - 1]);
    const binW = 10;
    const { labels, counts } = this.histogram(diffs, binW);
    const sec = this.secondary();
    state.charts.diffHistChart = new Chart(ctx, {
      type: 'bar',
      data: {
        labels,
        datasets: [{ data: counts, backgroundColor: sec + 'AA', borderColor: sec, borderWidth: 1, barPercentage: 0.95, categoryPercentage: 1 }]
      },
      options: {
        ...this.baseOptions(),
        scales: {
          x: { ...this.baseOptions().scales.x, title: { display: true, text: 'ΔRR (ms)', color: this.textDim(), font: { size: 11 } },
            ticks: { maxTicksLimit: 10, ...this.baseOptions().scales.x.ticks } },
          y: { ...this.baseOptions().scales.y, title: { display: true, text: 'Latidos', color: this.textDim(), font: { size: 11 } } }
        }
      }
    });
  },

  renderCleanChart(rrMs, removed = new Set()) {
    this.destroyChart('cleanChartInst');
    
    const canvas = document.getElementById('cleanChart');
    if (!canvas) return;
    // Medidas del propio canvas, en píxeles CSS: los clics usan las mismas unidades.
    const W = canvas.clientWidth || 800, H = canvas.clientHeight || 340;
    const ctx = this.fit(canvas, W, H);
    const pad = { t: 20, r: 20, b: 36, l: 50 };
    const plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
    const n = rrMs.length;
    if (n < 2) return;
    // La escala sigue a los latidos conservados; los quitados que quedan fuera se dibujan en el borde.
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < n; i++) if (!removed.has(i)) { if (rrMs[i] < lo) lo = rrMs[i]; if (rrMs[i] > hi) hi = rrMs[i]; }
    if (!isFinite(lo)) { lo = minOf(rrMs); hi = maxOf(rrMs); }
    const minV = lo * 0.97, maxV = hi * 1.03;
    const toX = i => pad.l + (i / (n - 1)) * plotW;
    const toY = v => MathUtils.clamp(pad.t + (1 - (v - minV) / (maxV - minV)) * plotH, pad.t, pad.t + plotH);

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--card').trim();
    ctx.fillRect(0, 0, W, H);

    // Grid
    ctx.strokeStyle = this.border(); ctx.lineWidth = 0.5;
    ctx.textAlign = 'right';
    for (const v of this.ticks(minV, maxV, 5)) {
      const y = toY(v);
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(W - pad.r, y); ctx.stroke();
      ctx.fillStyle = this.textDim(); ctx.font = '11px JetBrains Mono';
      ctx.fillText(v, pad.l - 6, y + 4);
    }
    ctx.textAlign = 'left'; ctx.fillText('RR (ms)', 6, 12);

    ctx.strokeStyle = this.accent(); ctx.lineWidth = 1;
    this.trace(ctx, rrMs, toX, toY, plotW, removed);

    // Removed points
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--error').trim();
    for (const idx of removed) {
      ctx.beginPath(); ctx.arc(toX(idx), toY(rrMs[idx]), 4, 0, 2 * Math.PI); ctx.fill();
    }

    // Normal points
    ctx.fillStyle = this.accent() + 'AA';
    if (n < plotW * 1.5) for (let i = 0; i < n; i++) {
      if (!removed.has(i)) {
        ctx.beginPath(); ctx.arc(toX(i), toY(rrMs[i]), 1.5, 0, 2 * Math.PI); ctx.fill();
      }
    }

    // X axis label
    ctx.fillStyle = this.textDim(); ctx.font = '11px JetBrains Mono'; ctx.textAlign = 'center';
    for (const b of this.beatTicks(n)) ctx.fillText(b, toX(b - 1), H - 20);
    ctx.fillText('Latido', pad.l + plotW / 2, H - 5);
    ctx.textAlign = 'left';

    // Store params for click detection
    canvas._chartParams = { W, H, toX, toY, pad, plotW, plotH, n, minV, maxV, rrMs };
  },
  
  // ── Interactive tachogram with draggable analysis windows ──
  renderInteractiveTachogram(rrMs, windows = [], draft = null) {
    const canvas = document.getElementById('tachogramInteractive');
    if (!canvas) return;
    const par = canvas.parentElement;
    const W = par.offsetWidth || 800, H = par.offsetHeight || 160;
    const ctx = this.fit(canvas, W, H);
    canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
    const pad = { t: 12, r: 16, b: 34, l: 46 };
    const pW  = W - pad.l - pad.r, pH = H - pad.t - pad.b;
    const n   = rrMs.length;
    if (n < 2) return;

    const minV = minOf(rrMs) * 0.97, maxV = maxOf(rrMs) * 1.03;
    const toX  = i => pad.l + (i / (n - 1)) * pW;
    const toY  = v => pad.t + (1 - (v - minV) / (maxV - minV)) * pH;

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = getComputedStyle(document.documentElement)
                    .getPropertyValue('--card').trim() || '#10151F';
    ctx.fillRect(0, 0, W, H);

    // Grid lines
    ctx.strokeStyle = this.border(); ctx.lineWidth = 0.5;
    for (const v of this.ticks(minV, maxV, 4)) {
      const y = toY(v);
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(W - pad.r, y); ctx.stroke();
      ctx.fillStyle = this.textDim(); ctx.font = '11px JetBrains Mono';
      ctx.textAlign = 'right';
      ctx.fillText(v, pad.l - 5, y + 4);
    }
    ctx.textAlign = 'left'; ctx.fillText('RR (ms)', 4, 9);

    // Existing windows
    for (const win of windows) {
      const x1 = toX(win.startBeat), x2 = toX(win.endBeat);
      const isActive = win.id === state.activeWindowId;
      ctx.fillStyle = win.color + (isActive ? '30' : '18');
      ctx.fillRect(x1, pad.t, x2 - x1, pH);
      ctx.strokeStyle = win.color + (isActive ? 'EE' : '70');
      ctx.lineWidth = isActive ? 2 : 1;
      ctx.strokeRect(x1, pad.t, x2 - x1, pH);
      // Label
      ctx.font = `${isActive ? 'bold ' : ''}12px Outfit`;
      ctx.fillStyle = win.color;
      ctx.fillText(win.label, Math.min(Math.max(x1 + 3, pad.l), W - pad.r - 60), pad.t + 11);
    }

    // Draft window (being drawn)
    if (draft) {
      const x1 = toX(Math.min(draft.startBeat, draft.endBeat));
      const x2 = toX(Math.max(draft.startBeat, draft.endBeat));
      ctx.fillStyle = 'rgba(0,194,212,0.12)';
      ctx.fillRect(x1, pad.t, x2 - x1, pH);
      ctx.strokeStyle = 'rgba(0,194,212,0.9)'; ctx.lineWidth = 2;
      ctx.setLineDash([5, 3]);
      ctx.strokeRect(x1, pad.t, x2 - x1, pH);
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(0,194,212,0.9)'; ctx.font = 'bold 11px JetBrains Mono';
      ctx.fillText(`${Math.abs(draft.endBeat - draft.startBeat)} latidos`, x1 + 4, pad.t + 11);
    }

    ctx.strokeStyle = this.accent(); ctx.lineWidth = 1.2;
    this.trace(ctx, rrMs, toX, toY, pW);

    // X-axis tick labels
    ctx.fillStyle = this.textDim(); ctx.font = '11px JetBrains Mono'; ctx.textAlign = 'center';
    for (const b of this.beatTicks(n)) ctx.fillText(b, toX(b - 1), H - 19);
    ctx.fillText('Latido', pad.l + pW / 2, H - 5);
    ctx.textAlign = 'left';

    // Store params for mouse events
    canvas._p = { pad, pW, pH, n, rrMs, toX,
      toBeat: x => Math.round(Math.max(0, Math.min(n - 1, (x - pad.l) / pW * (n - 1)))) };
  },

  // ── Sliding-window time series ──
  renderSlidingLine(canvasId, data, yKey, yLabel, color) {
    this.destroyChart(canvasId);
    const ctx = this.getCtx(canvasId);
    if (!ctx || !data.length) return;
    state.charts[canvasId] = new Chart(ctx, {
      type: 'line',
      data: {
        labels: data.map(d => d.t_center.toFixed(1)),
        datasets: [{ data: data.map(d => d[yKey] ?? null),
          borderColor: color || this.accent(), borderWidth: 1.5,
          pointRadius: 0, fill: false, tension: 0.25, spanGaps: true }]
      },
      options: {
        ...this.baseOptions(), animation: false,
        scales: {
          x: { ...this.baseOptions().scales.x,
            title: { display: true, text: 'Tiempo (min)', color: this.textDim(), font: { size: 11 } },
            ticks: { maxTicksLimit: 7, ...this.baseOptions().scales.x.ticks }},
          y: { ...this.baseOptions().scales.y,
            title: { display: true, text: yLabel, color: this.textDim(), font: { size: 11 } }}
        }
      }
    });
  },

  // ── PRSA curves ──
  renderPRSACurves(prsa) {
    ['prsaDecChart','prsaAccChart'].forEach(id => this.destroyChart(id));
    if (!prsa) return;
    const L       = prsa.L;
    const labels  = Array.from({ length: 2 * L }, (_, i) => i - L);
    const titleSz = this.rfs(12, 11);
    const axisSz  = this.rfs(11, 10);
    const base    = this.baseOptions();
    const compact = window.innerWidth < 480;

    [['prsaDecChart', prsa.prsa_d, this.secondary(), compact ? 'DC' : 'DC (desaceleración)'],
     ['prsaAccChart', prsa.prsa_a, this.accent(),    compact ? 'AC' : 'AC (aceleración)']
    ].forEach(([id, data, color, title]) => {
      const ctx = this.getCtx(id); if (!ctx) return;
      state.charts[id] = new Chart(ctx, {
        type: 'line',
        data: { labels, datasets: [{
          data, borderColor: color, borderWidth: 1.5, pointRadius: 0, fill: false
        }]},
        options: {
          ...base, animation: false,
          plugins: { ...base.plugins,
            title: { display: true, text: title,
              color: this.textDim(), font: { size: titleSz, family: 'Outfit' } }
          },
          scales: {
            x: { ...base.scales.x,
              title: { display: !compact, text: 'k (latidos desde ancla)',
                color: this.textDim(), font: { size: axisSz } },
              afterBuildTicks: axis => { axis.ticks = labels.flatMap((k, i) => k % 10 ? [] : [{ value: i }]); },
              ticks: { ...base.scales.x.ticks, autoSkip: false }
            },
            y: { ...base.scales.y,
              title: { display: !compact, text: 'RR (ms)',
                color: this.textDim(), font: { size: axisSz } }
            }
          }
        }
      });
    });
  },
};

// ===== DATA CLEANING =====
const Clean = {
  // La limpieza trabaja sobre una copia; la grabación solo cambia al guardar.
  rr: null,
  _reset: false,      // se volvió a la serie importada en esta sesión de limpieza
  _dragStart: null,

  get dirty() { return !!(state.cleanHistory.length); },

  /** Serie importada, sin ninguna limpieza. */
  original(rec) {
    const raw = rec.rawData ? HRV.normalize(rec.rawData) : null;
    return raw && raw.length >= (rec.rrMs?.length || 0) ? raw : [...rec.rrMs];
  },

  init() {
    const rec = state.currentRecording;
    if (!rec) return;
    this.rr = [...(rec.cleanRR || rec.rrMs)];
    this._reset = false;
    state.cleanHistory = [];
    state.removedBeats = new Set(rec.removedBeats || []);
    this.setMode(state.cleanMode || 'view');
    this.refresh();
  },

  refresh() { this.updateStats(); this.redraw(); },

  updateStats() {
    if (!this.rr) return;
    const total = this.rr.length, removed = state.removedBeats.size;
    document.getElementById('cleanTotal').textContent = total;
    document.getElementById('cleanRemoved').textContent = removed;
    document.getElementById('cleanPct').textContent = total ? ((total - removed) / total * 100).toFixed(1) + ' %' : '0 %';
  },

  redraw() {
    if (this.rr) Charts.renderCleanChart(this.rr, state.removedBeats || new Set());
  },

  setMode(mode) {
    state.cleanMode = mode;
    for (const m of ['view', 'select', 'range']) {
      document.getElementById('cleanMode' + m[0].toUpperCase() + m.slice(1))
        ?.setAttribute('aria-pressed', String(m === mode));
    }
    const helps = {
      view: 'Solo mirar: el gráfico no se modifica',
      select: 'Toca un latido para quitarlo o recuperarlo',
      range: 'Arrastra un rectángulo para quitar los latidos que contiene'
    };
    document.getElementById('cleanModeHelp').textContent = helps[mode] || '';
    const canvas = document.getElementById('cleanChart');
    if (canvas) {
      canvas.style.touchAction = mode === 'range' ? 'none' : 'manipulation';
      canvas.style.cursor = mode === 'view' ? 'default' : 'crosshair';
    }
  },

  /** Guarda el estado completo para poder deshacer cualquier operación. */
  _snapshot() {
    state.cleanHistory.push({ rr: this.rr, removed: new Set(state.removedBeats), reset: this._reset });
  },

  /** Lee un número de un campo; avisa y devuelve null si no sirve. */
  _num(id, name, min = 0) {
    const el = document.getElementById(id), v = parseFloat(el?.value);
    if (!isFinite(v) || v < min) {
      UI.notify(`Revisa el campo "${name}": falta un número válido`, 'error');
      el?.focus();
      return null;
    }
    return v;
  },

  /** Marca los latidos que cumplen test(i) y no estaban marcados. */
  _mark(test, what) {
    if (!this.rr) return;
    this._snapshot();
    let cnt = 0;
    for (let i = 0; i < this.rr.length; i++) {
      if (!state.removedBeats.has(i) && test(i)) { state.removedBeats.add(i); cnt++; }
    }
    if (!cnt) state.cleanHistory.pop();
    this.refresh();
    UI.notify(cnt ? `${plural(cnt, 'latido quitado', 'latidos quitados')} (${what})` : `Ningún latido por quitar (${what})`, 'success');
  },

  applyThreshold() {
    const min = this._num('threshMin', 'Mínimo'); if (min === null) return;
    const max = this._num('threshMax', 'Máximo'); if (max === null) return;
    if (min >= max) { UI.notify('El mínimo tiene que ser menor que el máximo', 'error'); return; }
    this._mark(i => this.rr[i] < min || this.rr[i] > max, `fuera de ${min} a ${max} ms`);
  },

  applySDFilter() {
    const sds = this._num('sdFilter', 'Desviaciones estándar'); if (sds === null || !this.rr) return;
    const active = this.rr.filter((_, i) => !state.removedBeats.has(i));
    if (active.length < 2) return;
    const mean = MathUtils.mean(active), sd = MathUtils.stdDev(active);
    const lo = mean - sds * sd, hi = mean + sds * sd;
    this._mark(i => this.rr[i] < lo || this.rr[i] > hi, `a más de ${sds} DE de la media`);
  },

  applyDiffFilter() {
    const thresh = this._num('diffThresh', 'Umbral de diferencia'); if (thresh === null) return;
    this._mark(i => i > 0 && Math.abs(this.rr[i] - this.rr[i - 1]) > thresh, `cambio mayor a ${thresh} ms`);
  },

  /** Último latido conservado antes de i, o -1. */
  _prevKept(i) {
    let p = i - 1;
    while (p >= 0 && state.removedBeats.has(p)) p--;
    return p;
  },

  /** Filtro de Malik: |RRi − RRprev| / RRprev > umbral. */
  applyMalikFilter() {
    const pct = this._num('malikThresh', 'Cambio máximo'); if (pct === null) return;
    const thresh = pct / 100;
    this._mark(i => {
      const p = this._prevKept(i);
      return p >= 0 && Math.abs(this.rr[i] - this.rr[p]) / this.rr[p] > thresh;
    }, `Malik, ${pct} %`);
  },

  /** Filtro de cociente: RRi / RRprev fuera de [1 − q, 1 + q]. */
  applyQuotientFilter() {
    const pct = this._num('quotientThresh', 'Tolerancia'); if (pct === null) return;
    const q = pct / 100;
    this._mark(i => {
      const p = this._prevKept(i);
      if (p < 0) return false;
      const ratio = this.rr[i] / this.rr[p];
      return ratio < (1 - q) || ratio > (1 + q);
    }, `cociente, ±${pct} %`);
  },

  interpolateRemoved() {
    if (!this.rr) return;
    const gone = state.removedBeats;
    if (!gone.size) { UI.notify('No hay latidos quitados que interpolar', 'error'); return; }
    const method = document.getElementById('interpMethod').value;
    const src = this.rr, n = src.length, out = [...src];
    const step = (i, dir) => { i += dir; while (i >= 0 && i < n && gone.has(i)) i += dir; return i >= 0 && i < n ? i : -1; };
    const left = new Set();
    let done = 0;
    for (const idx of [...gone].sort((a, b) => a - b)) {
      const prev = step(idx, -1), next = step(idx, 1);
      if (prev < 0 || next < 0) { left.add(idx); continue; }   // en los bordes no hay entre qué interpolar
      const t = (idx - prev) / (next - prev), p1 = src[prev], p2 = src[next];
      if (method === 'linear') out[idx] = p1 + (p2 - p1) * t;
      else if (method === 'cubic') {
        // Catmull-Rom (tensión 0.5)
        const pp = step(prev, -1), nn = step(next, 1);
        const p0 = pp >= 0 ? src[pp] : p1, p3 = nn >= 0 ? src[nn] : p2;
        out[idx] = 0.5 * ((2 * p1) + (-p0 + p2) * t + (2*p0 - 5*p1 + 4*p2 - p3) * t * t + (-p0 + 3*p1 - 3*p2 + p3) * t * t * t);
      } else out[idx] = (p1 + p2) / 2;
      done++;
    }
    if (!done) { UI.notify('Los latidos quitados están en los bordes y no se pueden interpolar', 'error'); return; }
    this._snapshot();
    this.rr = out;
    state.removedBeats = left;
    this.refresh();
    UI.notify(plural(done, 'latido interpolado', 'latidos interpolados') + (left.size ? `. ${left.size} en los bordes siguen quitados` : ''), 'success');
  },

  undoLast() {
    const prev = state.cleanHistory.pop();
    if (!prev) { UI.notify('No hay cambios que deshacer', 'error'); return; }
    this.rr = prev.rr; state.removedBeats = prev.removed; this._reset = prev.reset;
    this.refresh();
  },

  resetAll() {
    const rec = state.currentRecording;
    if (!rec || !this.rr) return;
    this._snapshot();
    this.rr = this.original(rec);
    this._reset = true;
    state.removedBeats = new Set();
    this.refresh();
    UI.notify('Volviste a la serie importada. Guarda para conservarla, o deshaz', 'success');
  },

  async saveClean() {
    const rec = state.currentRecording;
    if (!rec || !this.rr) return;
    const gone = state.removedBeats;
    const next = this.rr.filter((_, i) => !gone.has(i));
    if (next.length < 30) { UI.notify('Quedan menos de 30 latidos: recupera algunos antes de guardar', 'error'); return; }
    const analysis = HRV.fullAnalysis(next);
    if (!analysis) { UI.notify('No se pudo analizar la señal que quedó', 'error'); return; }

    let msg = 'Señal limpia guardada', kind = 'success';
    // Las ventanas guardan índices de latido relativos a la serie limpia. Al quitar
    // latidos la serie se acorta, así que hay que remapear esos índices.
    if (rec.windows?.length) {
      const map = new Array(this.rr.length).fill(-1);
      let ni = 0;
      for (let i = 0; i < this.rr.length; i++) if (!gone.has(i)) map[i] = ni++;
      const nearestKept = (b, dir) => {
        let i = b;
        while (i >= 0 && i < map.length && map[i] === -1) i += dir;
        return (i >= 0 && i < map.length) ? map[i] : null;
      };
      const kept = [];
      for (const w of rec.windows) {
        const ns = nearestKept(w.startBeat, 1);    // encoge desde el inicio
        const ne = nearestKept(w.endBeat, -1);     // encoge desde el final
        if (ns != null && ne != null && ne - ns >= 9) kept.push({ ...w, startBeat: ns, endBeat: ne });
      }
      const dropped = rec.windows.length - kept.length;
      if (this._reset && this.rr.length !== (rec.cleanRR || rec.rrMs).length) { msg += '. Revisa los límites de las ventanas'; kind = 'warn'; }
      if (dropped) { msg += `. ${plural(dropped, 'ventana quedó', 'ventanas quedaron')} sin latidos suficientes y se ${dropped === 1 ? 'eliminó' : 'eliminaron'}`; kind = 'warn'; }
      rec.windows = kept;
    }

    const { rrMs: _clean, ...metrics } = analysis;    // rec.rrMs conserva la serie importada
    rec.rrMs = this.original(rec);
    rec.cleanRR = next;
    rec.removedBeats = [];
    Object.assign(rec, metrics);
    for (const w of (rec.windows || [])) w.analysis = WindowMgr._analyze(w);
    rec.modified = Date.now();
    await DB.put('recordings', rec);
    state.removedBeats = new Set();
    state.cleanHistory = [];
    await App.loadRecordings();
    UI.notify(msg, kind);
    App.switchView('analyze');
  },

  // ── Punteros (mouse, lápiz y dedo) sobre el gráfico ──────────────────────
  _pos(e) {
    const r = document.getElementById('cleanChart').getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  },

  /** Quita o recupera el latido más cercano al toque. */
  handleCleanClick(e) {
    const p = document.getElementById('cleanChart')?._chartParams;
    if (state.cleanMode !== 'select' || !p || !this.rr) return;
    const { x, y } = this._pos(e);
    const reach = e.pointerType === 'touch' ? 24 : 14;
    const span = Math.ceil(reach / p.plotW * (p.n - 1)) + 1;
    const c = Math.round((x - p.pad.l) / p.plotW * (p.n - 1));
    let best = -1, bd = reach * reach;
    for (let i = Math.max(0, c - span); i <= Math.min(p.n - 1, c + span); i++) {
      const d = (p.toX(i) - x) ** 2 + (p.toY(this.rr[i]) - y) ** 2;
      if (d <= bd) { bd = d; best = i; }
    }
    if (best < 0) return;
    this._snapshot();
    if (!state.removedBeats.delete(best)) state.removedBeats.add(best);
    this.refresh();
  },

  handleCleanDown(e) {
    if (state.cleanMode !== 'range' || !this.rr) return;
    this._dragStart = this._pos(e);
    e.target.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  },

  /** Rectángulo arrastrado, traducido a latidos y milisegundos. */
  _rect(e) {
    const p = document.getElementById('cleanChart')._chartParams, q = this._pos(e), s = this._dragStart;
    const x0 = MathUtils.clamp(Math.min(s.x, q.x), p.pad.l, p.pad.l + p.plotW), x1 = MathUtils.clamp(Math.max(s.x, q.x), p.pad.l, p.pad.l + p.plotW);
    const y0 = MathUtils.clamp(Math.min(s.y, q.y), p.pad.t, p.pad.t + p.plotH), y1 = MathUtils.clamp(Math.max(s.y, q.y), p.pad.t, p.pad.t + p.plotH);
    const beat = x => Math.round((x - p.pad.l) / p.plotW * (p.n - 1));
    const ms = y => p.maxV - (y - p.pad.t) / p.plotH * (p.maxV - p.minV);
    return { x0, x1, y0, y1, from: beat(x0), to: beat(x1),
      // tocar el borde incluye lo que queda fuera de la escala
      hi: y0 <= p.pad.t ? Infinity : ms(y0), lo: y1 >= p.pad.t + p.plotH ? -Infinity : ms(y1) };
  },

  handleCleanMove(e) {
    const canvas = document.getElementById('cleanChart');
    if (!this._dragStart || !canvas?._chartParams) return;
    this.redraw();
    const ctx = canvas.getContext('2d'), b = this._rect(e);
    let cnt = 0;
    for (let i = b.from; i <= b.to; i++) if (!state.removedBeats.has(i) && this.rr[i] >= b.lo && this.rr[i] <= b.hi) cnt++;
    ctx.fillStyle = 'rgba(0,194,212,0.10)'; ctx.strokeStyle = 'rgba(0,194,212,0.85)';
    ctx.lineWidth = 1.5; ctx.setLineDash([5, 3]);
    ctx.fillRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
    ctx.strokeRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
    ctx.setLineDash([]);
    ctx.fillStyle = Charts.accent(); ctx.font = 'bold 12px JetBrains Mono';
    ctx.fillText(plural(cnt, 'latido', 'latidos'), b.x0 + 4, b.y0 > 30 ? b.y0 - 6 : b.y1 + 14);
  },

  handleCleanUp(e) {
    if (!this._dragStart) return;
    const b = this._rect(e);
    this._dragStart = null;
    if (b.x1 - b.x0 < 6 && b.y1 - b.y0 < 6) { this.redraw(); return; }
    this._mark(i => i >= b.from && i <= b.to && this.rr[i] >= b.lo && this.rr[i] <= b.hi, 'en el rectángulo');
  },

  cancelDrag() { if (this._dragStart) { this._dragStart = null; this.redraw(); } },

  // ── Operaciones que modifican valores ────────────────────────────────────

  /** Resta la recta de regresión y conserva la media. */
  detrendLinear() {
    if (!this.rr) return;
    const xs = [], ys = [];
    this.rr.forEach((v, i) => { if (!state.removedBeats.has(i)) { xs.push(i); ys.push(v); } });
    if (ys.length < 4) { UI.notify('Quedan muy pocos latidos para estimar la tendencia', 'error'); return; }
    const { slope, intercept } = MathUtils.linReg(xs, ys);
    const mean = MathUtils.mean(ys);
    this._snapshot();
    this.rr = this.rr.map((v, i) => state.removedBeats.has(i) ? v : v - (slope * i + intercept) + mean);
    this.refresh();
    UI.notify(`Tendencia de ${slope.toFixed(3)} ms por latido restada`, 'success');
  },

  /** Media móvil con los latidos conservados. */
  applyMovingAvgSmooth() {
    if (!this.rr) return;
    const v = this._num('smoothWin', 'Latidos a cada lado', 1); if (v === null) return;
    const hw = Math.min(20, Math.round(v)), rr = this.rr;
    this._snapshot();
    this.rr = rr.map((x, i) => {
      if (state.removedBeats.has(i)) return x;
      const nb = [];
      for (let k = Math.max(0, i - hw); k <= Math.min(rr.length - 1, i + hw); k++) if (!state.removedBeats.has(k)) nb.push(rr[k]);
      return nb.length > 1 ? MathUtils.mean(nb) : x;
    });
    this.refresh();
    UI.notify(`Media móvil aplicada (${plural(hw, 'latido', 'latidos')} a cada lado)`, 'success');
  },
};

// ===== ANALYSIS WINDOW MANAGER =====
const WindowMgr = {
  COLORS: ['#00C2D4','#FFA020','#00C896','#6488FF','#FF6B6B','#C084FC','#34D399','#FBBF24'],

  _nextColor() {
    const used = new Set((state.currentRecording?.windows || []).map(w => w.color));
    return this.COLORS.find(c => !used.has(c)) || this.COLORS[state.windows.length % this.COLORS.length];
  },

  getAll()    { return state.currentRecording?.windows || []; },
  getActive() { return this.getAll().find(w => w.id === state.activeWindowId) || null; },

  create(startBeat, endBeat) {
    if (!state.currentRecording) return null;
    if (!state.currentRecording.windows) state.currentRecording.windows = [];
    const sb = Math.min(startBeat, endBeat);
    const eb = Math.max(startBeat, endBeat);
    if (eb - sb < 9) { UI.notify('Una ventana necesita al menos 10 latidos', 'warn'); return null; }

    const win = {
      id:         Date.now() + '',
      label:      `Ventana ${state.currentRecording.windows.length + 1}`,
      color:      this._nextColor(),
      startBeat:  sb,
      endBeat:    eb,
      analysis:   null
    };
    win.analysis = this._analyze(win);
    state.currentRecording.windows.push(win);
    state.activeWindowId = win.id;
    return win;
  },

  /** Crea una ventana a partir de los minutos escritos en el formulario. */
  createFromForm(form) {
    const from = parseFloat(form.from.value) * 60000, to = parseFloat(form.to.value) * 60000;
    if (!(to > from)) { UI.notify('El final de la ventana tiene que ser mayor que el inicio', 'warn'); return; }
    const rr = state.currentRecording.cleanRR || state.currentRecording.rrMs;
    let t = 0, a = -1, b = -1;
    rr.forEach((v, i) => { t += v; if (a < 0 && t > from) a = i; if (t <= to) b = i; });
    if (a < 0) { UI.notify('El inicio queda fuera del registro', 'warn'); return; }
    this.finish(this.create(a, Math.max(a, b)));
  },

  /** Cierra el modo de dibujo y muestra la ventana recién creada. */
  finish(win) {
    if (!win) return;
    state.windowMode = false;
    document.getElementById('tachogramInteractive')?.classList.remove('mode-add');
    this.save();
    this.setActive(win.id);
  },

  rename(id, label) {
    const win = this.getAll().find(w => w.id === id);
    if (win && label.trim()) { win.label = label.trim(); this._refresh(); }
  },

  resize(id, startBeat, endBeat) {
    const win = this.getAll().find(w => w.id === id);
    if (!win) return;
    win.startBeat = Math.min(startBeat, endBeat);
    win.endBeat   = Math.max(startBeat, endBeat);
    win.analysis  = this._analyze(win);
    this._refresh();
  },

  delete(id) {
    if (!state.currentRecording?.windows) return;
    state.currentRecording.windows = state.currentRecording.windows.filter(w => w.id !== id);
    if (state.activeWindowId === id) UI.restoreFullRecording();
    this._refresh();
    this.save(); // persist deletion immediately
  },
  
  /** Prompts the user to rename a window; persists if confirmed. */
  startRename(id) {
    const win = this.getAll().find(w => w.id === id);
    if (!win) return;
    // Inline rename via a small inline input inside the chip
    const labelEl = document.querySelector(`.window-chip[data-wid="${id}"] .window-chip-label`);
    if (!labelEl) {
      const newName = prompt('Nuevo nombre de ventana:', win.label);
      if (newName?.trim()) { win.label = newName.trim(); this._refresh(); this.save(); }
      return;
    }
    const prev = win.label;
    labelEl.contentEditable = 'true';
    labelEl.style.background = 'var(--card2)';
    labelEl.style.borderRadius = '3px';
    labelEl.style.padding = '0 3px';
    labelEl.focus();
    const sel = window.getSelection(); sel.selectAllChildren(labelEl);
    const finish = () => {
      labelEl.contentEditable = 'false';
      labelEl.style.background = '';
      labelEl.style.padding = '';
      const newName = labelEl.textContent.trim();
      if (newName && newName !== prev) {
        win.label = newName; this._refresh(); this.save();
      } else {
        labelEl.textContent = prev;
      }
    };
    labelEl.onblur = finish;
    labelEl.onkeydown = e => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); labelEl.blur(); }
      if (e.key === 'Escape') { labelEl.textContent = prev; labelEl.blur(); }
    };
  },

  clearAll() {
    if (!confirm('¿Eliminar todas las ventanas de esta grabación?')) return;
    if (state.currentRecording) state.currentRecording.windows = [];
    UI.restoreFullRecording();
    this._refresh();
    this.save(); // persist immediately
  },

  setActive(id) {
    state.activeWindowId = id;
    this._refresh();
    UI.renderWindowMetrics(this.getActive());
    // En el teléfono los gráficos están en otra pestaña: la abre para que se vea el cambio
    if (window.innerWidth <= 768 && state.currentView === 'analyze') App.switchAnalyzeTab('charts');
    else requestAnimationFrame(() => App._redrawAnalysis());
  },

  toggleAddMode() {
    state.windowMode = !state.windowMode;
    state.windowDraft = null;
    const canvas = document.getElementById('tachogramInteractive');
    if (canvas) {
      canvas.className = state.windowMode ? 'mode-add' : '';
    }
    UI.renderWindowsPanel();
  },

  async save() {
    if (state.currentRecording) await DB.put('recordings', state.currentRecording);
  },

  _analyze(win) {
    const rr = state.currentRecording?.cleanRR || state.currentRecording?.rrMs;
    if (!rr) return null;
    const slice = rr.slice(win.startBeat, win.endBeat + 1);
    if (slice.length < 10) return null;
    const td = HRV.timeDomain(slice);
    const fd = HRV.frequencyDomain(slice);
    const nl = HRV.nonLinear(slice);
    const comp = HRV.composite(td, fd, nl, slice);
    return { td, fd, nl, comp, beatCount: slice.length, durationMin: MathUtils.sum(slice) / 60000 };
  },

  _refresh() {
    UI.renderWindowsPanel();
    const rr = state.currentRecording?.cleanRR || state.currentRecording?.rrMs;
    if (rr) Charts.renderInteractiveTachogram(rr, this.getAll(), null);
    // Immediately update the segments tab so renamed/added/deleted windows reflect there
    if (state.currentView === 'analyze' && state.dynamicTab === 'segments') {
      UI._renderDynamicTab('segments');
    }
  }
};

// ===== NON-STATIONARY / TIME-VARYING HRV =====
const NonStationary = {
  /**
   * Sliding-window time-domain metrics.
   * Returns [{t_center (min), sdnn, rmssd, meanHR, pnn50, start, end}]
   */
  sliding(rrMs, winBeats, stepBeats) {
    const n = rrMs.length;
    winBeats  = Math.min(winBeats  || state.settings.slidingWinBeats,  n);
    stepBeats = Math.min(stepBeats || state.settings.slidingStepBeats, winBeats);
    if (winBeats < 30) return [];

    const cumT = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) cumT[i + 1] = cumT[i] + rrMs[i];

    const results = [];
    for (let s = 0; s + winBeats <= n; s += stepBeats) {
      const seg = rrMs.slice(s, s + winBeats);
      const td  = HRV.timeDomain(seg);
      if (!td) continue;
      const t_center = (cumT[s] + cumT[s + winBeats]) / 2 / 60000;
      results.push({ t_center, start: s, end: s + winBeats,
        sdnn: td.sdnn, rmssd: td.rmssd, meanHR: td.meanHR,
        pnn50: td.pnn50, lf: null, hf: null, lfhf: null });
    }
    return results;
  },

  /**
   * Sliding-window frequency metrics (slower — uses LS on each window).
   * Only run if fewer than 500 windows.
   */
  slidingFreq(rrMs, winBeats, stepBeats) {
    const sliding = this.sliding(rrMs, winBeats, stepBeats);
    if (sliding.length > 400) return sliding; // skip if too many steps
    for (const w of sliding) {
      const seg = rrMs.slice(w.start, w.end);
      const fd  = HRV.frequencyDomain(seg);
      if (fd) { w.lf = fd.lf; w.hf = fd.hf; w.lfhf = fd.lfhf; }
    }
    return sliding;
  },

  /**
   * Phase-Rectified Signal Averaging (PRSA).
   * Deceleration Capacity (DC) and Acceleration Capacity (AC).
   * Ref: Bauer et al. (2006).
   */
  prsa(rrMs, L = 30) {
    const n = rrMs.length;
    if (n < L * 4) return null;

    const accum = (condition) => {
      let cnt = 0;
      const buf = new Float64Array(2 * L);
      for (let a = L; a < n - L; a++) {
        if (!condition(a)) continue;
        for (let k = -L; k < L; k++) buf[k + L] += rrMs[a + k];
        cnt++;
      }
      return cnt > 4 ? Array.from(buf, v => v / cnt) : null;
    };

    const prsa_d = accum(a => rrMs[a] >= rrMs[a - 1]);  // deceleration anchors
    const prsa_a = accum(a => rrMs[a] <  rrMs[a - 1]);  // acceleration anchors
    if (!prsa_d || !prsa_a) return null;

    // DC = capacity of heart rate deceleration (should be positive)
    const DC = (prsa_d[L] + prsa_d[L + 1] - prsa_d[L - 1] - prsa_d[L - 2]) / 4;
    const AC = (prsa_a[L] + prsa_a[L + 1] - prsa_a[L - 1] - prsa_a[L - 2]) / 4;
    return { DC: Math.round(DC * 10) / 10, AC: Math.round(AC * 10) / 10, prsa_d, prsa_a, L };
  },

  /**
   * Auto-segment the recording into N equal parts.
   * Useful for rest-exercise-rest protocols when segment boundaries are unknown.
   */
  autoSegment(rrMs, nSeg = 3) {
    const n  = rrMs.length;
    const sz = Math.floor(n / nSeg);
    return Array.from({ length: nSeg }, (_, i) => {
      const start = i * sz, end = (i === nSeg - 1) ? n : start + sz;
      const seg   = rrMs.slice(start, end);
      const td    = HRV.timeDomain(seg);
      const fd    = HRV.frequencyDomain(seg);
      const nl    = HRV.nonLinear(seg);
      return { i, start, end, label: `Segmento ${i + 1}`,
               durationMin: MathUtils.sum(seg) / 60000, td, fd, nl };
    });
  },

  /**
   * Running RMSSD (beat-by-beat, window of winBeats beats).
   * Very fast — useful for real-time trend lines.
   */
  runningRMSSD(rrMs, winBeats = 100) {
    const result = [];
    for (let i = winBeats; i <= rrMs.length; i++) {
      const seg   = rrMs.slice(i - winBeats, i);
      const diffs = seg.slice(1).map((v, j) => (v - seg[j]) ** 2);
      result.push({ idx: i, rmssd: Math.sqrt(MathUtils.mean(diffs)) });
    }
    return result;
  }
};

// ===== IMPORT/EXPORT =====
const IO = {
  dragover(e) { e.preventDefault(); document.getElementById('importDrop').classList.add('dragover'); },
  dragleave(e) { document.getElementById('importDrop').classList.remove('dragover'); },
  drop(e) {
    e.preventDefault(); document.getElementById('importDrop').classList.remove('dragover');
    this.handleFiles(e.dataTransfer.files);
  },

  /** Entry point para uno o varios archivos (input o drag-drop). El primero
   *  se carga para revisión ahora; el resto queda en cola y se carga solo,
   *  uno a uno, a medida que cada archivo previo se confirma. */
  handleFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    state.importQueue = files.slice(1);
    this._updateQueueBadge();
    this.handleFile(files[0]);
  },

  _updateQueueBadge() {
    const el  = document.getElementById('importQueueInfo');
    const cnt = document.getElementById('importQueueCount');
    if (!el || !cnt) return;
    const n = state.importQueue.length;
    cnt.textContent = n;
    el.style.display = n > 0 ? 'flex' : 'none';
  },

  /** Si un archivo falla al parsear, avanza solo al siguiente en cola (si hay). */
  _skipQueuedFile() {
    if (!state.importQueue.length) return;
    const next = state.importQueue.shift();
    this._updateQueueBadge();
    this.handleFile(next);
  },

  /** Muestra el error dentro del diálogo y sigue con el próximo archivo, si hay. */
  _importFail(msg) {
    UI.notify(msg, 'error');
    if (state.importQueue.length) { this._skipQueuedFile(); return; }
    const el = document.getElementById('importDetected');
    el.style.display = 'block'; el.classList.add('is-error'); el.textContent = msg;
  },

  async handleFile(file) {
    if (!file) return;
    document.getElementById('fileInput').value = '';     // permite volver a elegir el mismo archivo
    document.getElementById('importDetected').classList.remove('is-error');
    document.getElementById('importConfirmBtn').disabled = false;
    // Resetea la UI de revisión para que no queden restos del archivo
    // anterior (sobre todo si ese falló al parsear).
    state.importBuffer = null;
    document.getElementById('importSettings').style.display = 'none';
    document.getElementById('importConfirmBtn').style.display = 'none';
    document.getElementById('importDetected').style.display = 'none';
    document.getElementById('importPreview').style.display = 'none';
    const colSelReset = document.getElementById('importColSelector');
    if (colSelReset) colSelReset.style.display = 'none';

    let text;
    try { text = (await file.text()).replace(/^\uFEFF/, ''); }
    catch { this._importFail(`No se pudo leer "${file.name}"`); return; }
    const detected = Parse.detect(text);
    if (!detected) { this._importFail(`"${file.name}" está vacío`); return; }

    state.importBuffer = { text, detected, values: null, filename: file.name };

    const meta = detected.commentMeta || {};

    // ── Autofill name/tags from embedded metadata ──────────────────────────
    const nameVal = meta['Filename'] || file.name.replace(/\.(csv|txt)$/i, '');
    document.getElementById('importName').value = nameVal;
    if (meta['Tags']) document.getElementById('importTags').value = meta['Tags'];

    // ── CSV with column headers: show column selector ──────────────────────
    const colSel = document.getElementById('importColSelector');
    if (detected.format === 'csv-header' && detected.header?.length > 1) {
      const hdr   = detected.header;
      const rows  = Parse.getPreviewRows(detected);

      document.getElementById('importColPreview').innerHTML =
        `<table class="col-table">
           <thead><tr>${hdr.map((h, i) =>
             `<th scope="col"><button type="button" onclick="IO._setRRCol(${i})">${esc(h) || 'Columna ' + (i + 1)}</button></th>`
           ).join('')}</tr></thead>
           <tbody>${rows.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody>
         </table>`;

      // Populate column selects
      const optHTML = hdr.map((h, i) => `<option value="${i}">${i + 1}: ${esc(h)}</option>`).join('');
      const rrSel   = document.getElementById('importRRCol');
      if (rrSel) { rrSel.innerHTML = optHTML; rrSel.value = String(Math.max(0, detected.rrIdx)); }
      // Set unit from column name heuristic
      const rrColName = (hdr[detected.rrIdx] || '').toLowerCase();
      const unitSel = document.getElementById('importUnit');
      if (unitSel) {
        if (rrColName.includes('(ms)') || rrColName.includes('ms'))       unitSel.value = 'ms';
        else if (rrColName.includes('(s)') || rrColName.endsWith(' s'))   unitSel.value = 's';
        else                                                                unitSel.value = 'auto';
      }

      if (colSel) colSel.style.display = 'block';
      document.getElementById('importPreview').style.display = 'none';
      document.getElementById('importUnitFallback').style.display = 'none';
      document.getElementById('importDetected').style.display  = 'block';
      this._updateImportPreview();

    } else {
      // ── Plain text / no-header CSV: simple flow ────────────────────────────
      const values = Parse.parse(text, detected);
      if (!values || values.length < 5) { this._importFail(`"${file.name}" no tiene intervalos RR que se puedan leer. Revisa que haya un número por fila`); return; }
      state.importBuffer.values = values;
      const unit = MathUtils.median(values) < 5 ? 's' : 'ms';
      document.getElementById('importDetected').style.display = 'block';
      this._describe(values);
      document.getElementById('importPreview').style.display = 'block';
      document.getElementById('importPreviewData').textContent =
        values.slice(0, 10).map(v => v.toFixed(unit === 's' ? 4 : 1)).join('  ');
      if (colSel)  colSel.style.display = 'none';
      document.getElementById('importUnitFallback').style.display = '';
    }

    document.getElementById('importSettings').style.display = 'grid';
    document.getElementById('importConfirmBtn').style.display = 'flex';
    document.getElementById('importConfirmBtn').focus();

    const sel = document.getElementById('importFolder');
    sel.innerHTML = '<option value="">Sin carpeta</option>';
    for (const f of state.folders) sel.add(new Option(f.name, f.id));
  },

  /** Resume lo leído y avisa si los valores no parecen intervalos RR. */
  _describe(values, col = '') {
    const el = document.getElementById('importDetected');
    const med = MathUtils.median(values), secs = med < 5, ms = secs ? med * 1000 : med;
    const total = MathUtils.sum(values) * (secs ? 1 : 0.001) / 60;
    const odd = ms < 250 || ms > 2500;
    el.classList.toggle('is-error', odd);
    el.innerHTML = `${col ? `Columna <strong>${esc(col)}</strong>: ` : ''}<strong>${values.length} intervalos</strong>, ` +
      `${total.toFixed(1)} min, en ${secs ? 'segundos' : 'milisegundos'}.` +
      (odd ? ` La mediana es ${ms.toFixed(0)} ms, fuera de lo esperable para intervalos RR. ¿Puede ser frecuencia cardíaca u otra columna?` : '');
  },

  /** Called when user clicks a column header in the preview table. */
  _setRRCol(idx) {
    const sel = document.getElementById('importRRCol');
    if (sel) { sel.value = String(idx); this._updateImportPreview(); }
  },

  /** Parses with the currently selected RR column and updates the simple preview. */
  _updateImportPreview() {
    const buf = state.importBuffer;
    if (!buf?.detected) return;
    const rrIdx  = parseInt(document.getElementById('importRRCol')?.value ?? '0');
    const values = Parse.parse(buf.text, buf.detected, rrIdx);
    buf.values   = values;
    document.querySelectorAll('#importColPreview th').forEach((th, i) => th.classList.toggle('sel', i === rrIdx));
    document.getElementById('importConfirmBtn').disabled = !values.length;
    if (!values.length) {
      const el = document.getElementById('importDetected');
      el.classList.add('is-error'); el.textContent = 'Esa columna no tiene números. Elige otra.';
      document.getElementById('importPreview').style.display = 'none';
      return;
    }
    const unit = MathUtils.median(values) < 5 ? 's' : 'ms';
    document.getElementById('importPreview').style.display = 'block';
    document.getElementById('importPreviewData').textContent =
      values.slice(0, 10).map(v => v.toFixed(unit === 's' ? 4 : 1)).join('  ');
    this._describe(values, buf.detected.header?.[rrIdx] ?? '');
  },

  async confirmImport() {
    const buf = state.importBuffer;
    if (!buf) return;

    // Resolve values: for CSV-header use the selected column
    if (buf.detected.format === 'csv-header') {
      const rrIdx = parseInt(document.getElementById('importRRCol')?.value
                             ?? buf.detected.rrIdx ?? 0);
      buf.values  = Parse.parse(buf.text, buf.detected, rrIdx);
    }
    // Unit override — usa el selector correspondiente al flujo activo
    // (ambos existen en el DOM, pero solo uno está visible por archivo).
    const unitOverride = (buf.detected.format === 'csv-header'
      ? document.getElementById('importUnit')?.value
      : document.getElementById('importUnitTxt')?.value) || 'auto';

    const name = document.getElementById('importName').value || 'Grabación sin nombre';
    const folderId = document.getElementById('importFolder').value || null;
    const tagsRaw = document.getElementById('importTags').value;
    const tagNames = tagsRaw.split(',').map(t => t.trim()).filter(Boolean);

    // Apply unit override before normalisation
    let rawVals = buf.values;
    if (unitOverride === 's')   rawVals = rawVals.map(v => v * 1000);
    else if (unitOverride === 'ms') rawVals = rawVals; // already ms
    // Normalize
    const rrMs = HRV.normalize(rawVals);
    
    if (!rrMs || rrMs.length < 10) { UI.notify('Se necesitan al menos 10 intervalos RR', 'error'); return; }

    // Compute analysis
    const analysis = HRV.fullAnalysis(rrMs);

    // Process tags
    const tagIds = [];
    for (const tn of tagNames) {
      let tag = state.tags.find(t => t.name.toLowerCase() === tn.toLowerCase());
      if (!tag) {
        tag = { id: String(Date.now()) + '_' + String(Math.floor(Math.random() * 1e6)),
                name: tn, color: '#00C2D4', created: Date.now() };
        state.tags.push(tag);
        await DB.put('tags', tag);
      }
      tagIds.push(tag.id);
    }

    const recording = {
      id: Date.now() + '',
      name, folderId, tagIds, created: Date.now(), modified: Date.now(),
      rawData: buf.values, rrMs, cleanRR: [...rrMs],
      metadata: {}, removedBeats: [],
      ...analysis
    };

    await DB.put('recordings', recording);
    await App.loadRecordings();

    if (state.importQueue.length) {
      // Quedan archivos en cola: nos quedamos en el modal y cargamos el
      // siguiente, heredando la carpeta elegida (si el archivo no trae la suya).
      const nextFile    = state.importQueue.shift();
      const carryFolder = document.getElementById('importFolder')?.value || '';
      this._updateQueueBadge();
      UI.notify(`"${name}" importada, ${rrMs.length} latidos`, 'success');
      await this.handleFile(nextFile);
      const folderSel = document.getElementById('importFolder');
      if (folderSel && carryFolder && !folderSel.value) folderSel.value = carryFolder;
      return;
    }

    UI.closeModal('importModal');
    UI.notify(`"${name}" importada, ${rrMs.length} latidos`, 'success');
    state.currentRecording = recording;
    App.switchView('analyze');
    UI.renderAnalysis(recording);
    state.importBuffer = null;
  },

  
  /** Columnas disponibles para exportar los intervalos RR crudos (ver exportCSV).
   *  `label`/`get` reciben la unidad activa ('ms'|'s') para las columnas que la usan. */
  RR_EXPORT_COLUMNS: [
    { key: 'beat', label: () => 'beat',           get: (v, i, t, u) => i + 1 },
    { key: 'rr',   label: u => `rr_${u}`,         get: (v, i, t, u) => u === 's' ? (v / 1000).toFixed(4) : v.toFixed(2) },
    { key: 'hr',   label: () => 'hr_bpm',         get: (v, i, t, u) => (60000 / v).toFixed(2) },
    { key: 'cum',  label: u => `cumulative_${u}`, get: (v, i, t, u) => u === 's' ? t.toFixed(3) : (t * 1000).toFixed(1) },
  ],

  /** Exporta los intervalos RR crudos de una grabación.
   *  @param {object} recording
   *  @param {object} [options]
   *  @param {string[]} [options.columns] - claves de RR_EXPORT_COLUMNS a incluir (por defecto: todas)
   *  @param {'csv'|'txt'} [options.format] - 'csv' = coma + encabezado (por defecto) · 'txt' = tabulador, sin encabezado
   *  @param {'ms'|'s'} [options.unit] - unidad de tiempo para columnas RR y acumulado (por defecto: 'ms')
   */
  async exportCSV(recording, options = {}) {
    if (!recording) return;
    const format = options.format === 'txt' ? 'txt' : 'csv';
    const unit   = options.unit === 's' ? 's' : 'ms';
    const cols = options.columns?.length
      ? this.RR_EXPORT_COLUMNS.filter(c => options.columns.includes(c.key))
      : this.RR_EXPORT_COLUMNS;
    if (!cols.length) return;

    const rr    = recording.cleanRR || recording.rrMs;
    const sep   = format === 'txt' ? '\t' : ',';
    const lines = format === 'txt' ? [] : [cols.map(c => c.label(unit)).join(sep)];
    let t = 0;
    rr.forEach((v, i) => {
      t += v / 1000;
      lines.push(cols.map(c => c.get(v, i, t, unit)).join(sep));
    });

    const ext  = format === 'txt' ? 'txt' : 'csv';
    const mime = format === 'txt' ? 'text/plain' : 'text/csv';
    this._download(lines.join('\n') + '\n', `${recording.name}_RR.${ext}`, mime);
  },

  /** Lee el formato y las columnas seleccionadas en #dataExportModal y exporta la grabación activa. */
  exportRRDataFromModal() {
    const rec = state.currentRecording;
    if (!rec) return;
    const format  = document.getElementById('dataExportFormat')?.value || 'csv';
    const unit    = document.getElementById('dataExportUnit')?.value || 'ms';
    const columns = [];
    if (document.getElementById('dataExportColBeat')?.checked) columns.push('beat');
    if (document.getElementById('dataExportColRR')?.checked)   columns.push('rr');
    if (document.getElementById('dataExportColHR')?.checked)   columns.push('hr');
    if (document.getElementById('dataExportColCum')?.checked)  columns.push('cum');
    if (!columns.length) { UI.notify('Selecciona al menos una columna', 'error'); return; }
    this.exportCSV(rec, { format, columns, unit });
    UI.closeModal('dataExportModal');
    UI.notify(`Datos exportados (${format.toUpperCase()})`, 'success');
  },

  async exportMetricsCSV(recording) {
    const { td, fd, nl, comp } = recording;
    const meta = recording.metadata || {};

    const rows = [['Categoría', 'Métrica', 'Valor', 'Unidad', 'Referencia']];
    const add  = (cat, label, val, unit = '', ref = '') =>
      rows.push([cat, label, val ?? '', unit, ref]);

    // Metadatos
    add('Metadatos', 'Nombre grabación',    recording.name);
    add('Metadatos', 'Paciente / ID',       meta.name       || '');
    add('Metadatos', 'Código estudio',      meta.id         || '');
    add('Metadatos', 'Fecha',               recDate(recording).toLocaleString('es'));
    add('Metadatos', 'Sexo biológico',      meta.sex        || '');
    add('Metadatos', 'Edad',               meta.age         || '', 'años');
    add('Metadatos', 'Condición/Protocolo', meta.condition  || '');
    add('Metadatos', 'Institución',         meta.institution|| '');
    add('Metadatos', 'Medicamentos',        meta.meds       || '');

    // Dominio temporal
    if (td) {
      add('Tiempo', 'N latidos',         td.n,          'latidos', '');
      add('Tiempo', 'Duración',          td.totalDuration ? (td.totalDuration/60).toFixed(2) : '', 'min');
      add('Tiempo', 'RR medio',          td.mean,       'ms',   '600 a 1000');
      add('Tiempo', 'RR mediano',        td.medianRR,   'ms');
      add('Tiempo', 'RR mínimo',         td.minRR,      'ms');
      add('Tiempo', 'RR máximo',         td.maxRR,      'ms');
      add('Tiempo', 'Rango de RR',        td.rrRange,    'ms');
      add('Tiempo', 'SDNN',              td.sdnn,       'ms',   '50 a 100');
      add('Tiempo', 'RMSSD',             td.rmssd,      'ms',   '20 a 50');
      add('Tiempo', 'NN50',              td.nn50,       'latidos');
      add('Tiempo', 'pNN50',             td.pnn50,      '%',    '> 5');
      add('Tiempo', 'NN20',              td.nn20,       'latidos');
      add('Tiempo', 'pNN20',             td.pnn20,      '%',    '> 30');
      add('Tiempo', 'CV',                td.cv,         '%',    '3 a 10');
      add('Tiempo', 'Índice triangular', td.triIndex,   'u.a.', 'solo 24 h');
      add('Tiempo', 'FC media',          td.meanHR,     'lpm',  '60 a 100');
      add('Tiempo', 'DE de la FC',       td.sdHR,       'lpm',  '');
      add('Tiempo', 'FC mínima',         td.minHR,      'lpm');
      add('Tiempo', 'FC máxima',         td.maxHR,      'lpm');
      if (td.sdann != null) add('Tiempo', 'SDANN', td.sdann, 'ms', 'solo 24 h');
      if (td.sdnni != null) add('Tiempo', 'Índice SDNN', td.sdnni, 'ms', 'solo 24 h');
    }

    // Dominio frecuencial
    if (fd) {
      add('Frecuencia', 'VLF',           fd.vlf,      'ms²', '');
      add('Frecuencia', 'LF',            fd.lf,       'ms²', '');
      add('Frecuencia', 'HF',            fd.hf,       'ms²', '');
      add('Frecuencia', 'Potencia total',fd.total,    'ms²');
      add('Frecuencia', 'LF norm',       fd.lfNorm,   'n.u.','54 (Task Force, 1996)');
      add('Frecuencia', 'HF norm',       fd.hfNorm,   'n.u.','29 (Task Force, 1996)');
      add('Frecuencia', 'LF/HF',         fd.lfhf,     '',    '1.5 a 2.0 (Task Force, 1996)');
      add('Frecuencia', 'Pico LF',       fd.lfPeakF,  'Hz',  'cerca de 0.1');
      add('Frecuencia', 'Pico HF',       fd.hfPeakF,  'Hz',  '0.2 a 0.3');
    }

    // No lineal
    if (nl) {
      add('No lineal', 'SD1',               nl.sd1,    'ms',  '15 a 40');
      add('No lineal', 'SD2',               nl.sd2,    'ms',  '50 a 130');
      add('No lineal', 'SD1/SD2',           nl.sd1sd2, '',    '0.25 a 0.50');
      add('No lineal', 'SampEn',            nl.sampen, '','1 a 2');
      add('No lineal', 'ApEn',              nl.apen,   '','0.7 a 1.5');
      add('No lineal', 'DFA α1',            nl.alpha1, '',    '0.75 a 1.25');
      add('No lineal', 'DFA α2',            nl.alpha2, '',    '0.85 a 1.35');
      add('No lineal', 'Dimensión de correlación',nl.corrDim,'',  '');
    }

    // Índices compuestos
    if (comp) {
      add('Compuestos', 'CVI',                       comp.cvi,         '',    '3.5 a 5.0');
      add('Compuestos', 'CSI',                       comp.csi,         '',    '2 a 5');
      add('Compuestos', 'GSI',                       comp.gsi,         'ms',  '30 a 80');
      add('Compuestos', 'Índice de tensión (Baevsky)',comp.stressIndex, 'u.a.','50 a 150');
      add('Compuestos', 'Proporción de HF',          comp.vagusPower,  '%',   '');
      add('Compuestos', 'Proporción de LF',          comp.symPower,    '%',   '');
      add('Compuestos', 'DC',                        comp.dc,          'ms',  'solo 24 h');
      add('Compuestos', 'AC',                        comp.ac,          'ms',  '');
    }

    // Ventanas de análisis — todos los índices
    for (const w of (recording.windows || [])) {
      if (!w.analysis) continue;
      const { td: wt, fd: wf, nl: wn, comp: wc } = w.analysis;
      const p = `Ventana "${w.label}"`;
      const b = `${w.analysis.beatCount ?? '?'} latidos, ${(w.analysis.durationMin ?? 0).toFixed(2)} min`;
      add(p, 'Latidos / Duración', b);
      if (wt) {
        add(p,'RR medio',    wt.mean,     'ms'); add(p,'RR mediano', wt.medianRR, 'ms');
        add(p,'RR mínimo',   wt.minRR,    'ms'); add(p,'RR máximo',  wt.maxRR,    'ms');
        add(p,'SDNN',        wt.sdnn,     'ms'); add(p,'RMSSD',      wt.rmssd,    'ms');
        add(p,'NN50',        wt.nn50,  'lat.'); add(p,'pNN50',       wt.pnn50,    '%');
        add(p,'NN20',        wt.nn20,  'lat.'); add(p,'pNN20',       wt.pnn20,    '%');
        add(p,'CV',          wt.cv,       '%'); add(p,'Índice triangular',wt.triIndex,'u.a.');
        add(p,'FC media',    wt.meanHR, 'lpm'); add(p,'DE de la FC',       wt.sdHR,   'lpm');
        add(p,'FC mínima',   wt.minHR,  'lpm'); add(p,'FC máxima',   wt.maxHR,  'lpm');
      }
      if (wf) {
        add(p,'VLF',         wf.vlf,   'ms²'); add(p,'LF',          wf.lf,    'ms²');
        add(p,'HF',          wf.hf,    'ms²'); add(p,'Potencia total',   wf.total, 'ms²');
        add(p,'LF norm',     wf.lfNorm,'n.u.'); add(p,'HF norm',    wf.hfNorm,'n.u.');
        add(p,'LF/HF',       wf.lfhf,     ''); add(p,'Pico LF',    wf.lfPeakF,'Hz');
        add(p,'Pico HF',     wf.hfPeakF, 'Hz');
      }
      if (wn) {
        add(p,'SD1',         wn.sd1,   'ms'); add(p,'SD2',          wn.sd2,   'ms');
        add(p,'SD1/SD2',     wn.sd1sd2,  ''); add(p,'SampEn',       wn.sampen,'');
        add(p,'ApEn',        wn.apen, ''); add(p,'DFA α1',       wn.alpha1,   '');
        add(p,'DFA α2',      wn.alpha2,   ''); add(p,'Dimensión de correlación',  wn.corrDim,  '');
      }
      if (wc) {
        add(p,'CVI',         wc.cvi,      ''); add(p,'CSI',          wc.csi,      '');
        add(p,'GSI',         wc.gsi,    'ms'); add(p,'Índice de tensión (Baevsky)', wc.stressIndex,'u.a.');
        add(p,'Proporción de HF',  wc.vagusPower,'%'); add(p,'Proporción de LF',wc.symPower,'%');
        add(p,'DC',          wc.dc,     'ms'); add(p,'AC',            wc.ac,    'ms');
      }
    }

    const csv = '\uFEFF' + rows.map(r => r.map(csvCell).join(',')).join('\n') + '\n';   // con BOM, para que Excel lea los tildes
    this._download(csv, `${recording.name}_metricas.csv`, 'text/csv');
  },

  exportJSON(recording) {
    const data = { ...recording, rawData: undefined };
    delete data.rawData;
    this._download(JSON.stringify(data, null, 2), `${recording.name}.json`, 'application/json');
  },

  async exportBackup() {
    const recordings = await DB.getAll('recordings');
    const folders = await DB.getAll('folders');
    const tags = await DB.getAll('tags');
    const settings = await DB.getAll('settings');
    const backup = { version: 1, date: new Date().toISOString(), recordings, folders, tags, settings };
    this._download(JSON.stringify(backup, null, 2), `HRVStudio_copia_${new Date().toISOString().slice(0,10)}.json`, 'application/json');
    UI.notify(`Copia descargada con ${plural(recordings.length, 'grabación', 'grabaciones')}`, 'success');
  },

  async importBackup() {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = '.json';
    input.onchange = async e => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        let data;
        try { data = JSON.parse(await file.text()); } catch { data = null; }
        const ok = v => Array.isArray(v) && v.every(x => x && typeof x === 'object' && /^[\w.-]+$/.test(x.id));
        if (!data?.version || !ok(data.recordings) || !data.recordings.every(x => Array.isArray(x.rrMs) && ok(x.windows || [])) || !ok(data.folders || []) || !ok(data.tags || [])) {
          UI.notify('Ese archivo no es una copia de HRV Studio', 'error'); return;
        }
        const when = data.date ? ` del ${new Date(data.date).toLocaleDateString('es')}` : '';
        const now = state.recordings.length;
        if (!confirm(`La copia${when} tiene ${plural(data.recordings.length, 'grabación', 'grabaciones')}.` +
          (now ? ` Va a reemplazar ${now === 1 ? 'la grabación' : `las ${now} grabaciones`} que tienes ahora.` : '') + ' ¿Restaurarla?')) return;
        await DB.replaceAll({
          recordings: data.recordings, folders: data.folders || [], tags: data.tags || [],
          ...(ok((data.settings || []).map(x => ({ ...x, id: x?.key }))) && data.settings?.length ? { settings: data.settings } : {})
        });
        state.currentRecording = null; state.activeWindowId = null; state.cleanHistory = [];
        await App.loadAll();
        App.switchView('library');
        UI.notify(`Copia restaurada: ${plural(data.recordings.length, 'grabación', 'grabaciones')}`, 'success');
      } catch (err) { console.error(err); UI.notify('No se pudo restaurar la copia. Tus datos anteriores siguen igual', 'error'); }
    };
    input.click();
  },

  async exportBatch() {
    const format = document.getElementById('batchFormat')?.value || 'csv';
    const recs   = this._getBatchRecordings();
    if (!recs.length) { UI.notify('Ninguna grabación cumple esas condiciones', 'error'); return; }

    // Shared helper: one row object per recording or per window
    const makeRow = (r, win = null) => {
      const meta  = r.metadata || {};
      const folder= state.folders.find(f => f.id === r.folderId);
      const tags  = (r.tagIds || []).map(id => state.tags.find(t => t.id === id)?.name).filter(Boolean).join(';');
      const td    = win ? win.analysis?.td  : r.td  || {};
      const fd    = win ? win.analysis?.fd  : r.fd  || {};
      const nl    = win ? win.analysis?.nl  : r.nl  || {};
      const comp  = win ? win.analysis?.comp: r.comp || {};
      return {
        Nombre:        r.name,
        Ventana:       win ? win.label : 'Completo',
        Paciente:      meta.name || '',
        Sexo:          meta.sex  || '',
        Edad:          meta.age  || '',
        Fecha:         recDate(r).toLocaleDateString('es'),
        Condicion:     meta.condition || '',
        Carpeta:       folder?.name  || '',
        Etiquetas:     tags,
        N_latidos:     win ? (win.analysis?.beatCount ?? '') : ((r.cleanRR || r.rrMs)?.length || ''),
        Duracion_min:  td?.totalDuration ? (td.totalDuration / 60).toFixed(2) : (win?.analysis?.durationMin?.toFixed(2) ?? ''),
        MeanRR:        td?.mean,    SDNN:  td?.sdnn,  RMSSD: td?.rmssd,
        pNN50:         td?.pnn50,   pNN20: td?.pnn20, CV:    td?.cv,
        TriIndex:      td?.triIndex,FC_media: td?.meanHR,
        SD_FC:         td?.sdHR,    FC_min: td?.minHR, FC_max: td?.maxHR,
        SDANN:         td?.sdann,   SDNNi: td?.sdnni,
        VLF:           fd?.vlf,     LF:    fd?.lf,    HF:    fd?.hf,
        PotTotal:      fd?.total,   LF_norm: fd?.lfNorm, HF_norm: fd?.hfNorm,
        LF_HF:         fd?.lfhf,   Pico_LF: fd?.lfPeakF, Pico_HF: fd?.hfPeakF,
        SD1:           nl?.sd1,    SD2:    nl?.sd2,  SD1_SD2: nl?.sd1sd2,
        SampEn:        nl?.sampen, ApEn:   nl?.apen, DFA_a1: nl?.alpha1, DFA_a2: nl?.alpha2,
        CVI:           comp?.cvi,  CSI:    comp?.csi, GSI:    comp?.gsi,
        Stress_Index:  comp?.stressIndex,
        Vagus_Power:   comp?.vagusPower,  Sym_Power: comp?.symPower,
        DC:            comp?.dc,   AC:     comp?.ac
      };
    };

    // Collect all rows (recording + its windows)
    const allRows = [];
    for (const r of recs) {
      allRows.push(makeRow(r, null));
      for (const w of (r.windows || [])) {
        if (w.analysis) allRows.push(makeRow(r, w));
      }
    }

    if (format === 'csv') {
      const headers = Object.keys(allRows[0]);
      const csv = [headers.join(','),
        ...allRows.map(row =>
          headers.map(h => csvCell(row[h])).join(','))
      ].join('\n');
      this._download(csv, 'HRVStudio_lote.csv', 'text/csv');

    } else if (format === 'json') {
      const data = recs.map(r => { const d = { ...r }; delete d.rawData; return d; });
      this._download(JSON.stringify(data, null, 2), 'HRVStudio_lote.json', 'application/json');
    }

    UI.notify(`${plural(recs.length, 'grabación exportada', 'grabaciones exportadas')}${format === 'csv' ? ` en ${plural(allRows.length, 'fila', 'filas')}` : ''}`, 'success');
  },

  /** Devuelve las grabaciones que coinciden con los filtros activos en el panel de lote. */
  _getBatchRecordings() {
    const mode = document.getElementById('batchMode')?.value || 'all';
    let recs = [...state.recordings];

    if (mode === 'folder') {
      const fid = document.getElementById('batchFolder')?.value;
      if (fid) recs = recs.filter(r => r.folderId === fid);

    } else if (mode === 'individual') {
      const selected = [...document.querySelectorAll('#batchRecordingList input:checked')]
        .map(el => el.value);
      recs = recs.filter(r => selected.includes(r.id));

    } else if (mode === 'filter') {
      const sex      = document.getElementById('batchSex')?.value;
      const tagId    = document.getElementById('batchTagFilter')?.value;
      const filtFid  = document.getElementById('batchFilterFolder')?.value;
      const dateFrom = document.getElementById('batchDateFrom')?.value;
      const dateTo   = document.getElementById('batchDateTo')?.value;
      const sdnnMin  = parseFloat(document.getElementById('batchSdnnMin')?.value);
      const sdnnMax  = parseFloat(document.getElementById('batchSdnnMax')?.value);
      const beatsMin = parseFloat(document.getElementById('batchBeatsMin')?.value);

      if (sex)             recs = recs.filter(r => (r.metadata?.sex || '') === sex);
      if (tagId)           recs = recs.filter(r => (r.tagIds || []).includes(tagId));
      if (filtFid)         recs = recs.filter(r => r.folderId === filtFid);
      if (dateFrom)        recs = recs.filter(r => recDate(r) >= new Date(dateFrom + 'T00:00:00'));
      if (dateTo)          recs = recs.filter(r => recDate(r) <= new Date(dateTo + 'T23:59:59.999'));
      if (!isNaN(sdnnMin)) recs = recs.filter(r => (r.td?.sdnn  ?? 0)        >= sdnnMin);
      if (!isNaN(sdnnMax)) recs = recs.filter(r => (r.td?.sdnn  ?? Infinity)  <= sdnnMax);
      if (!isNaN(beatsMin))recs = recs.filter(r => ((r.cleanRR || r.rrMs)?.length ?? 0)      >= beatsMin);
    }
    return recs;
  },

  exportReportHTML() {
    const rec = state.currentRecording;
    if (!rec) { UI.notify('Selecciona una grabación primero', 'error'); return; }
    const clinical = state.reportClinical;
    const html = this._buildStandaloneReportHTML(rec, clinical);
    const suffix = clinical ? '_clinico' : '_paciente';
    this._download(html, `${rec.name}_reporte${suffix}.html`, 'text/html');
    UI.notify('Reporte guardado en tus descargas', 'success');
  },
  
  _buildStandaloneReportHTML(rec, clinical = state.reportClinical) {
    const m    = MathUtils.fmt;
    const meta = Object.fromEntries(Object.entries(rec.metadata || {}).map(([k, v]) => [k, esc(v)]));
    // Solo los datos que se ingresaron: dos por fila, y los textos largos en su propia fila
    const mins = rec.td?.totalDuration ? (rec.td.totalDuration / 60).toFixed(1) + ' min' : '';
    const short = [['Paciente / ID', meta.name], ['Código de estudio', meta.id], ['Fecha de nacimiento', meta.dob], ['Sexo', meta.sex],
      ['Edad', meta.age && meta.age + ' años'], ['Peso', meta.weight && meta.weight + ' kg'], ['Altura', meta.height && meta.height + ' cm'],
      ['Duración', meta.duration || mins]].filter(([, v]) => v);
    const subject = short.reduce((h, [k, v], i) => i % 2
        ? h + `<th>${k}</th><td>${v}</td></tr>`
        : h + `<tr><th>${k}</th><td${i === short.length - 1 ? ' colspan="3"' : ''}>${v}</td>${i === short.length - 1 ? '</tr>' : ''}`, '') +
      [['Condición / Protocolo', meta.condition], ['Medicamentos', meta.meds], ['Institución / Estudio', meta.institution], ['Notas clínicas', meta.notes]]
        .filter(([, v]) => v).map(([k, v]) => `<tr><th>${k}</th><td colspan="3">${v}</td></tr>`).join('');
    const { td, fd, nl, comp } = rec;
    const rr   = rec.cleanRR || rec.rrMs;
    const ls     = rr && rr.length >= 30  ? LombScargle.compute(rr, state.settings) : null;
    const wins   = rec.windows || [];
    const MI     = METRIC_INFO;
    const bandTxt = b => `${state.settings[b + 'Min']} a ${state.settings[b + 'Max']} Hz`;
    // Precompute per-window PSD for embedded charts
    const winChartData = wins.filter(w => w.analysis).map(w => {
        const slice  = rr ? Array.from(rr.slice(w.startBeat, w.endBeat + 1)) : [];
        const wLs    = slice.length >= 30 ? LombScargle.compute(slice, state.settings) : null;
        const wt     = w.analysis.td;
        const wf     = w.analysis.fd;
        const wn     = w.analysis.nl;
        const wc     = w.analysis.comp;
        return {
          label:  w.label,  color:  safeColor(w.color),
          rr:     slice.slice(0, 20000).map(v => +v.toFixed(1)),
          psdF:   wLs ? wLs.freqs : null,
          psdP:   wLs ? wLs.psd   : null,
          vlfMin: state.settings.vlfMin, vlfMax: state.settings.vlfMax,
          lfMin:  state.settings.lfMin,  lfMax:  state.settings.lfMax,
          hfMin:  state.settings.hfMin,  hfMax:  state.settings.hfMax,
          // Metrics for the bar
          beats:  w.analysis.beatCount ?? slice.length,
          dur:    w.analysis.durationMin,
          sdnn:   wt?.sdnn,   rmssd:  wt?.rmssd,  pnn50:  wt?.pnn50,
          meanHR: wt?.meanHR, lfhf:   wf?.lfhf,   sd1:    wn?.sd1,
          sd2:    wn?.sd2,    sampen: wn?.sampen,  dc:     wc?.dc,
          lf:     wf?.lf,    hf:     wf?.hf,      lfNorm: wf?.lfNorm,
          hfNorm: wf?.hfNorm
        };
      });
    const now     = new Date().toLocaleString('es');
    const dateStr = recDate(rec).toLocaleString('es');

    const row  = (label, val, unit, normal, interp) => clinical
      ? `<tr><td class="lc">${label}</td><td class="vc">${val ?? '—'}</td><td class="uc">${unit}</td><td class="nc">${normal}</td><td class="ic">${interp}</td></tr>`
      : `<tr><td class="lc">${label}</td><td class="vc">${val ?? '—'}</td><td class="uc">${unit}</td><td class="nc">${normal}</td></tr>`;
    const theadRow = firstLabel => clinical
      ? `<tr><th>${firstLabel}</th><th>Valor</th><th>Unidad</th><th>Referencia</th><th>Cómo leerla</th></tr>`
      : `<tr><th>${firstLabel}</th><th>Valor</th><th>Unidad</th><th>Referencia</th></tr>`;
    return `<!DOCTYPE html>
      <html lang="es">
      <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <title>Reporte HRV: ${esc(rec.name)}</title>
      <link rel="preconnect" href="https://fonts.googleapis.com">
      <link href="https://fonts.googleapis.com/css2?family=Inter:ital,wght@0,300;0,400;0,500;0,600;0,700;1,400&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
      <script src="https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js"></script>
      <style>
      *{box-sizing:border-box;margin:0;padding:0}
      body{font-family:'Inter',system-ui,sans-serif;font-size:13px;color:#1a2535;background:#eaeff7;line-height:1.55;-webkit-print-color-adjust:exact;print-color-adjust:exact}
      .page{max-width:980px;margin:28px auto;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 6px 40px rgba(0,0,0,.12)}
      /* HEADER */
      .rh{background:linear-gradient(135deg,#09253f 0%,#0d3a5a 55%,#1558a0 100%);padding:32px 44px;color:#fff}
      .rh-brand{font-size:10px;font-weight:600;letter-spacing:2.8px;text-transform:uppercase;color:rgba(255,255,255,.4);margin-bottom:10px}
      .rh-title{font-size:26px;font-weight:700;letter-spacing:-.4px;margin-bottom:4px}
      .rh-sub{font-size:14px;color:rgba(255,255,255,.6);margin-bottom:22px;font-weight:300}
      .rh-pills{display:flex;gap:28px;flex-wrap:wrap;padding-top:16px;border-top:1px solid rgba(255,255,255,.12)}
      .rh-pill{font-size:10.5px;color:rgba(255,255,255,.5);line-height:1.8}
      .rh-pill strong{display:block;font-size:12.5px;font-weight:600;color:#fff}
      /* BODY */
      .rb{padding:36px 44px}
      /* SECTION */
      .sec{margin-bottom:32px}
      .sec-title{display:flex;align-items:center;gap:9px;font-size:10px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#09253f;padding-bottom:8px;margin-bottom:16px;border-bottom:2px solid #d0dae9}
      .sec-title-bar{width:4px;height:15px;background:linear-gradient(180deg,#1558a0,#0d3a5a);border-radius:2px;flex-shrink:0}
      /* PATIENT GRID */
      .pt-table{width:100%;border-collapse:collapse;border-radius:8px;overflow:hidden}
      .pt-table th{background:#f1f5fb;padding:8px 14px;font-size:11px;font-weight:600;color:#4a5e78;
        text-align:left;border:1px solid #d8e2f0;width:21%}
      .pt-table td{padding:8px 14px;font-size:12px;border:1px solid #d8e2f0;width:29%}
      .pt-table td.nd{color:#b0baca}
      /* METRICS TABLE */
      .mt{width:100%;border-collapse:collapse;font-size:12px;border:1px solid #d8e2f0;border-radius:8px;overflow:hidden}
      .mt thead tr{background:linear-gradient(90deg,#09253f,#1558a0)}
      .mt thead th{padding:10px 14px;font-size:10.5px;font-weight:600;color:#fff;text-align:left;letter-spacing:.5px}
      .mt tbody tr:nth-child(even){background:#f7fafd}
      .mt tbody tr:hover{background:#ebf2fc}
      .mt td{padding:8px 14px;border-bottom:1px solid #e8eef6;vertical-align:top;line-height:1.45}
      .mt td.lc{font-weight:500;color:#2d3f55;min-width:190px}
      .mt td.vc{font-family:'JetBrains Mono',monospace;font-weight:600;color:#1457b8;font-size:12.5px;min-width:80px}
      .mt td.uc{color:#8a9bb8;min-width:55px;font-size:11px}
      .mt td.nc{color:#257339;font-size:11px;min-width:150px}
      .mt td.ic{color:#8a5200;font-size:11px}
      .mt tbody tr:last-child td{border-bottom:none}
      .wt .vc{text-align:right}
      .wt-dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:6px}
      /* NOTE */
      .note{background:#f0f5fc;border-left:3px solid #1558a0;padding:9px 14px;font-size:11px;color:#4a5e78;margin-top:10px;border-radius:0 6px 6px 0;line-height:1.55}
      /* FOOTER */
      .rf{background:#f1f5fb;padding:18px 44px;border-top:1px solid #d8e2f0;font-size:10.5px;color:#6a7d96;line-height:1.8}
      .rf strong{color:#4a5e78}
      /* PRINT */
      @media print{
        body{background:#fff}
        .page{box-shadow:none;border-radius:0;max-width:100%;margin:0}
        .rh,.mt thead tr{-webkit-print-color-adjust:exact;print-color-adjust:exact}
        .mt tbody tr:nth-child(even){-webkit-print-color-adjust:exact;print-color-adjust:exact}
        .sec,.mt,.chart-wrap{break-inside:avoid}
      }
      .chart-wrap{background:#f7fafd;border:1px solid #d8e2f0;border-radius:8px;padding:14px}
      .chart-label{font-size:9.5px;font-weight:700;letter-spacing:1.4px;text-transform:uppercase;color:#4a5e78;margin-bottom:8px}
      .ch2col{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:14px}
      .ch2col-big{display:grid;grid-template-columns:3fr 2fr;gap:14px}
      .chart-note{font-size:9.5px;color:#6b7d95;margin-top:6px}
      .chart-legend{font-size:9px;color:#8a9bb8;margin-bottom:6px;display:flex;gap:10px;flex-wrap:wrap}
        /* ── Section dividers ── */
        .sec-divider{margin:28px 0 20px;padding:14px 22px;
          background:linear-gradient(135deg,#09253f 0%,#0d3a5a 50%,#1558a0 100%);
          border-radius:10px;color:#fff}
        .sec-divider-title{font-size:18px;font-weight:700;letter-spacing:-.3px;margin-bottom:3px}
        .sec-divider-sub{font-size:11px;opacity:.6}
        /* ── Per-window chart cards ── */
        .win-card{margin-bottom:28px;border:1px solid #d0dae9;border-radius:12px;
          overflow:hidden;break-inside:avoid;page-break-inside:avoid;background:#fff;
          box-shadow:0 2px 10px rgba(0,0,0,.06)}
        .win-card-hdr{padding:12px 20px;display:flex;align-items:center;gap:10px;color:#fff;font-size:14px;font-weight:600}
        .win-card-hdr-dot{width:11px;height:11px;border-radius:50%;
          border:2px solid rgba(255,255,255,.5);flex-shrink:0}
        .win-card-hdr-meta{margin-left:auto;font-size:10px;font-weight:400;opacity:.65}
        .win-chart-block{padding:14px 18px;border-bottom:1px solid #eef2f8}
        .win-chart-label{font-size:8px;font-weight:700;letter-spacing:2px;
          text-transform:uppercase;color:#6a7d96;margin-bottom:8px}
        .win-chart-pair{display:grid;grid-template-columns:1fr 1fr;border-bottom:1px solid #eef2f8}
        .win-chart-pair-item{padding:14px 18px}
        .win-chart-pair-item:first-child{border-right:1px solid #eef2f8}
        .win-metrics-bar{display:flex;flex-wrap:wrap;background:#f7fafd}
        .wm-item{flex:1;min-width:90px;text-align:center;padding:11px 8px;
          border-right:1px solid #eef2f8}
        .wm-item:last-child{border-right:none}
        .wm-label{font-size:8px;font-weight:700;letter-spacing:1.2px;
          text-transform:uppercase;color:#8a9bb8;margin-bottom:4px}
        .wm-val{font-family:'JetBrains Mono',monospace;font-size:18px;
          font-weight:700;color:#1457b8;line-height:1}
        .wm-unit{font-size:9px;color:#b0baca;margin-top:3px}
        .wm-nd{color:#c0cad8 !important}
        @media (max-width:640px){.rh,.rb,.rf{padding-left:18px;padding-right:18px}.page{margin:0;border-radius:0}.ch2col,.ch2col-big,.win-chart-pair{grid-template-columns:minmax(0,1fr)}.sec{overflow-x:auto}.ch2col>*,.ch2col-big>*,.win-chart-pair>*{min-width:0}.win-chart-pair-item:first-child{border-right:0;border-bottom:1px solid #eef2f8}}
        @media print{
          .win-card{break-inside:avoid;page-break-inside:avoid}
          .sec-divider{background:linear-gradient(135deg,#09253f,#1558a0)!important;
            -webkit-print-color-adjust:exact;print-color-adjust:exact}
          #sec-ii{break-before:page;page-break-before:always}
        }
        </style>
      </head>
      <body>
      <div class="page">
      
      <div class="rh">
        <div class="rh-brand">HRV Studio · Variabilidad de la frecuencia cardíaca</div>
        <div class="rh-title">Reporte de HRV</div>
        <div class="rh-sub">${esc(rec.name)}</div>
        <div class="rh-pills">
          <div class="rh-pill">Generado<strong>${now}</strong></div>
          <div class="rh-pill">Grabación<strong>${dateStr}</strong></div>
          <div class="rh-pill">Latidos<strong>${rr?.length ?? '—'}</strong></div>
          <div class="rh-pill">Duración<strong>${td?.totalDuration ? (td.totalDuration/60).toFixed(1)+' min' : '—'}</strong></div>
                    <div class="rh-pill">Software<strong>HRV Studio ${APP_VERSION}</strong></div>
        </div>
      </div>
      
      <div class="rb">
      
      <div class="sec">
        <div class="sec-title"><span class="sec-title-bar"></span>Sujeto y protocolo</div>
        <table class="pt-table">
          <tbody>
            ${subject}
          </tbody>
        </table>
      </div>
      
      <div class="sec">
        <div class="sec-title"><span class="sec-title-bar"></span>Gráficos</div>
        <div class="ch2col">
          <div class="chart-wrap">
            <div class="chart-label">Tacograma${rr && rr.length > 2000 ? ' (primeros 2\u2009000 latidos)' : ''}</div>
            <div style="height:155px;position:relative"><canvas id="rpt-tacho"></canvas></div>
          </div>
          <div class="chart-wrap">
            <div class="chart-label">Histograma de intervalos RR</div>
            <div style="height:155px;position:relative"><canvas id="rpt-hist"></canvas></div>
          </div>
        </div>
        <div class="ch2col-big">
          <div class="chart-wrap">
            <div class="chart-label">Densidad espectral de potencia</div>
            <div class="chart-legend">
              <span><span style="color:rgba(21,88,160,.9)">■</span> VLF (${bandTxt('vlf')})</span>
              <span><span style="color:rgba(192,120,0,.85)">■</span> LF (${bandTxt('lf')})</span>
              <span><span style="color:rgba(20,87,184,.8)">■</span> HF (${bandTxt('hf')})</span>
            </div>
            <div style="height:170px;position:relative"><canvas id="rpt-psd"></canvas></div>
          </div>
          <div class="chart-wrap">
            <div class="chart-label">Diagrama de Poincaré</div>
            <canvas id="rpt-poincare" style="display:block;width:100%;height:200px"></canvas>
          </div>
        </div>
      </div>

      ${winChartData.length ? `
      <div class="sec-divider">
        <div class="sec-divider-title">Registro completo</div>
        <div class="sec-divider-sub">${rr?.length ?? '?'} latidos · ${td?.totalDuration ? (td.totalDuration/60).toFixed(1) : '?'} min</div>
      </div>` : ''}

      ${td ? `<div class="sec">
        <div class="sec-title"><span class="sec-title-bar"></span>Dominio temporal</div>
        <table class="mt">
          <thead>${theadRow('Métrica')}</thead>
          <tbody>
            ${row('Media RR', m(td.mean,1), 'ms', MI.meanRR.r, MI.meanRR.a)}
            ${row('FC media', m(td.meanHR,1), 'lpm', '60 a 100 lpm', 'La HRV depende de la frecuencia cardíaca: compárala junto con ella')}
            ${row('FC mínima / FC máxima', m(td.minHR,1)+' / '+m(td.maxHR,1), 'lpm', '', 'Valores extremos aislados suelen ser artefactos')}
            ${row('SDNN', m(td.sdnn,1), 'ms', MI.sdnn.r, MI.sdnn.a)}
            ${row('RMSSD', m(td.rmssd,1), 'ms', MI.rmssd.r, MI.rmssd.a)}
            ${row('pNN50', m(td.pnn50,1), '%', MI.pnn50.r, MI.pnn50.a)}
            ${row('NN50', td.nn50, 'latidos', 'Depende de duración', 'Para comparar registros usa pNN50')}
            ${row('pNN20', m(td.pnn20,1), '%', MI.pnn20.r, MI.pnn20.a)}
            ${row('CV (coeficiente de variación)', m(td.cv,2), '%', MI.cv.r, MI.cv.a)}
            ${row('Índice triangular', m(td.triIndex,1), 'u.a.', MI.triIndex.r, MI.triIndex.a)}
            ${row('RR mínimo / RR máximo', td.minRR+' / '+td.maxRR, 'ms', '', 'Valores extremos: posibles ectópicos o artefactos, revisa el tacograma')}
            ${row('DE de la FC', m(td.sdHR,1), 'lpm', '', 'Aumenta con cambios de nivel, como los del ejercicio')}
            ${td.sdann != null ? row('SDANN', m(td.sdann,1), 'ms', MI.sdann.r, MI.sdann.a) : ''}
            ${td.sdnni != null ? row('Índice SDNN', m(td.sdnni,1), 'ms', MI.sdnni.r, MI.sdnni.a) : ''}
            ${row('Latidos', td.n, 'latidos', '5 min o más', 'Un registro corto hace menos estables todos los índices')}
          </tbody>
        </table>
      </div>` : ''}
      
      ${fd ? `<div class="sec">
        <div class="sec-title"><span class="sec-title-bar"></span>Dominio de la frecuencia (periodograma tipo Lomb-Scargle)</div>
        <table class="mt">
          <thead>${theadRow('Banda / Métrica')}</thead>
          <tbody>
            ${row(`VLF (${bandTxt('vlf')})`, fd.vlf, 'ms²', MI.vlf.r, MI.vlf.a)}
            ${row(`LF (${bandTxt('lf')})`, fd.lf, 'ms²', MI.lf.r, MI.lf.a)}
            ${row(`HF (${bandTxt('hf')})`, fd.hf, 'ms²', MI.hf.r, MI.hf.a)}
            ${row('Potencia total (VLF + LF + HF)', fd.total, 'ms²', '', 'Resume la variabilidad total, igual que SDNN²')}
            ${row('LF normalizada', m(fd.lfNorm,1), 'n.u.', MI.lfNorm.r, MI.lfNorm.a)}
            ${row('HF normalizada', m(fd.hfNorm,1), 'n.u.', MI.hfNorm.r, MI.hfNorm.a)}
            ${row('Razón LF/HF', m(fd.lfhf,3), '', MI.lfhf.r, MI.lfhf.a)}
            ${row('Frecuencia pico LF', fd.lfPeakF, 'Hz', MI.lfPeakF.r, MI.lfPeakF.a)}
            ${row('Frecuencia pico HF', fd.hfPeakF, 'Hz', MI.hfPeakF.r, MI.hfPeakF.a)}
          </tbody>
        </table>
      </div>` : ''}
      
      ${nl ? `<div class="sec">
        <div class="sec-title"><span class="sec-title-bar"></span>Análisis no lineal</div>
        <table class="mt">
          <thead>${theadRow('Métrica')}</thead>
          <tbody>
            ${row('SD1 (Poincaré, corto plazo)', m(nl.sd1,1), 'ms', MI.sd1.r, MI.sd1.a)}
            ${row('SD2 (Poincaré, largo plazo)', m(nl.sd2,1), 'ms', MI.sd2.r, MI.sd2.a)}
            ${row('SD1/SD2', m(nl.sd1sd2,3), '', MI.sd1sd2.r, MI.sd1sd2.a)}
            ${row('SampEn (entropía muestral)', nl.sampen != null ? m(nl.sampen,3) : '—', '', MI.sampen.r, MI.sampen.a)}
            ${row('ApEn (entropía aproximada)', nl.apen != null ? m(nl.apen,3) : '—', '', MI.apen.r, MI.apen.a)}
            ${nl.alpha1 != null ? row('DFA α1 (4 a 16 latidos)', m(nl.alpha1,3), '', MI.alpha1.r, MI.alpha1.a) : ''}
            ${nl.alpha2 != null ? row('DFA α2 (16 a 64 latidos)', m(nl.alpha2,3), '', MI.alpha2.r, MI.alpha2.a) : ''}
            ${nl.corrDim != null ? row('Dimensión de correlación', m(nl.corrDim,3), '', MI.corrDim.r, MI.corrDim.a) : ''}
          </tbody>
        </table>
        <div class="note">Parámetros: SampEn/ApEn m=${state.settings.sampEnM}, r=${state.settings.sampEnR}×SDNN. DFA calculado según Peng et al. (1995). Dimensión de correlación con el método de Grassberger y Procaccia.</div>
      </div>` : ''}
      
      ${comp ? `<div class="sec">
        <div class="sec-title"><span class="sec-title-bar"></span>Índices compuestos</div>
        <table class="mt">
          <thead>${theadRow('Índice')}</thead>
          <tbody>
            ${comp.cvi != null ? row('CVI', m(comp.cvi,3), '', MI.cvi.r, MI.cvi.a) : ''}
            ${comp.csi != null ? row('CSI (SD2/SD1)', m(comp.csi,2), '', MI.csi.r, MI.csi.a) : ''}
            ${comp.gsi != null ? row('GSI (media geométrica de SD1 y SD2)', m(comp.gsi,1), 'ms', MI.gsi.r, MI.gsi.a) : ''}
            ${comp.stressIndex != null ? row('Índice de tensión de Baevsky', m(comp.stressIndex,2), 'u.a.', MI.stressIndex.r, MI.stressIndex.a) : ''}
            ${comp.vagusPower != null ? row('Proporción de HF', m(comp.vagusPower,1), '%', MI.vagusPower.r, MI.vagusPower.a) : ''}
            ${comp.symPower != null ? row('Proporción de LF', m(comp.symPower,1), '%', MI.symPower.r, MI.symPower.a) : ''}
            ${comp.dc != null ? row('DC (capacidad de desaceleración)', m(comp.dc,2), 'ms', MI.dc.r, MI.dc.a) : ''}
            ${comp.ac != null ? row('AC (capacidad de aceleración)', m(comp.ac,2), 'ms', MI.ac.r, MI.ac.a) : ''}
          </tbody>
        </table>
      </div>` : ''}
      
      ${winChartData.length ? `
      <div id="sec-ii" class="sec-divider">
        <div class="sec-divider-title">Análisis por ventanas</div>
        <div class="sec-divider-sub">${plural(winChartData.length, 'ventana', 'ventanas')}</div>
      </div>
      <div id="win-charts-container"></div>` : ''}

      ${IO._buildWindowsReportSection(wins)}
      
      </div>
      
      <div class="rf">
        <strong>Referencias:</strong>
        Task Force ESC/NASPE (1996) <em>Eur Heart J</em> 17:354–381 ·
        Peng CK et al. (1995) <em>Chaos</em> 5:82 ·
        Bauer A et al. (2006) <em>Lancet</em> 367:1674–1681 ·
        Richman JS &amp; Moorman JR (2000) <em>Am J Physiol</em> 278:H2039.<br>
        <strong>Aviso:</strong> reporte generado con HRV Studio ${APP_VERSION} para investigación y docencia. Los valores de referencia son orientativos y dependen del protocolo, la duración del registro y la edad. No reemplaza una evaluación clínica.
      </div>
      
      </div>
      <script id="hrv-chart-data" type="application/json">${JSON.stringify({
        rr:       rr ? Array.from(rr, v => +v.toFixed(1)) : [],
        psdF:     ls ? ls.freqs : null,
        psdP:     ls ? ls.psd   : null,
        vlfMin:   state.settings.vlfMin, vlfMax: state.settings.vlfMax,
        lfMin:    state.settings.lfMin,  lfMax:  state.settings.lfMax,
        hfMin:    state.settings.hfMin,  hfMax:  state.settings.hfMax,
        winData:  winChartData
      }).replace(/</g, '\\u003c')}</script>
      <script>
      (function(){
        var D;
        try { D=JSON.parse(document.getElementById('hrv-chart-data').textContent); } catch(e){ return; }
        var C={a:'#1457b8',s:'#c07800',g:'#e8eef6',t:'#8a9bb8'};
        var BF={family:'JetBrains Mono,monospace',size:9};
        function ax(sx,sy){
          return {responsive:true,maintainAspectRatio:false,animation:false,
            plugins:{legend:{display:false},tooltip:{enabled:false}},
            scales:{
              x:Object.assign({grid:{color:C.g,lineWidth:.5},ticks:{color:C.t,font:BF,maxTicksLimit:8}},sx||{}),
              y:Object.assign({grid:{color:C.g,lineWidth:.5},ticks:{color:C.t,font:BF}},sy||{})
            }};
        }
        document.addEventListener('DOMContentLoaded',function(){
          try{rTacho();}   catch(e){}
          try{rHist();}    catch(e){}
          try{rPSD();}     catch(e){}
          try{rPoincare();}catch(e){}
        });
        // Mínimo y máximo sin pasar la serie como argumentos: un Holter tiene 100 mil latidos
        function ext(a){ var lo=Infinity,hi=-Infinity; for(var i=0;i<a.length;i++){ if(a[i]<lo)lo=a[i]; if(a[i]>hi)hi=a[i]; } return [lo,hi]; }
        // La escala sigue a LF y HF cuando la VLF las deja fuera de la vista
        function psdAxes(F,P,lf,el){
          var top=0,all=0,i;
          for(i=0;i<F.length;i++){ if(P[i]>all)all=P[i]; if(F[i]>=lf&&P[i]>top)top=P[i]; }
          var crop=top>0&&all>top*3,marks=[];
          for(i=1;i<F.length;i++) if(Math.floor(F[i]/.05+1e-9)>Math.floor(F[i-1]/.05+1e-9)) marks.push({value:i});
          if(crop){ var n=document.createElement('div'); n.className='chart-note';
            n.textContent='Escala ajustada a LF y HF: la VLF sigue fuera del gráfico.'; el.parentElement.parentElement.appendChild(n); }
          return ax(
            {title:{display:true,text:'Frecuencia (Hz)',color:C.t,font:{size:9}},afterBuildTicks:function(a){a.ticks=marks;},
              ticks:{color:C.t,font:BF,autoSkip:false,maxRotation:0,callback:function(v){return (Math.round(F[v]/.05)*.05).toFixed(2);}}},
            Object.assign({title:{display:true,text:'ms\u00B2/Hz',color:C.t,font:{size:9}},
              ticks:{color:C.t,font:BF,maxTicksLimit:6,callback:function(v){return crop&&v>top*1.09?'':Number(v).toLocaleString('es-CL');}}},crop?{max:top*1.1}:{}));
        }
        function rTacho(){
          var el=document.getElementById('rpt-tacho');
          if(!el||!D.rr.length||typeof Chart==='undefined') return;
          new Chart(el,{type:'line',
            data:{labels:D.rr.slice(0,2000).map(function(_,i){return i+1;}),
              datasets:[{data:D.rr.slice(0,2000),borderColor:C.a,borderWidth:1.2,pointRadius:0,fill:false,tension:0}]},
            options:ax(
              {title:{display:true,text:'Latido',color:C.t,font:{size:9}},ticks:{color:C.t,font:BF,autoSkip:false,maxRotation:0},
                afterBuildTicks:function(a){ var n=Math.min(D.rr.length,2000),s=n>1200?250:n>600?200:n>250?100:25,t=[{value:0}];
                  for(var i=s;i<=n;i+=s) t.push({value:i-1}); a.ticks=t; }},
              {title:{display:true,text:'RR (ms)',color:C.t,font:{size:9}}})});
        }
        function rHist(){
          var el=document.getElementById('rpt-hist');
          if(!el||!D.rr.length||typeof Chart==='undefined') return;
          var bW=20,bins={},R=ext(D.rr);
          for(var b=Math.floor(R[0]/bW)*bW;b<=R[1];b+=bW) bins[b]=0;
          D.rr.forEach(function(v){ bins[Math.floor(v/bW)*bW]++; });
          new Chart(el,{type:'bar',
            data:{labels:Object.keys(bins),
              datasets:[{data:Object.values(bins),backgroundColor:C.a+'AA',borderColor:C.a,borderWidth:1,barPercentage:1,categoryPercentage:1}]},
            options:ax(
              {title:{display:true,text:'RR (ms)',color:C.t,font:{size:9}},ticks:{color:C.t,font:BF,maxTicksLimit:10}},
              {title:{display:true,text:'N',color:C.t,font:{size:9}}})});
        }
        function rPSD(){
          var el=document.getElementById('rpt-psd');
          if(!el||!D.psdF||!D.psdP||typeof Chart==='undefined') return;
          var bg=D.psdF.map(function(f){
            if(f>=D.vlfMin&&f<D.vlfMax) return'rgba(21,88,160,.55)';
            if(f>=D.lfMin &&f<D.lfMax)  return'rgba(192,120,0,.55)';
            if(f>=D.hfMin &&f<D.hfMax)  return'rgba(20,87,184,.45)';
            return'rgba(100,120,150,.1)';
          });
          new Chart(el,{type:'bar',
            data:{labels:D.psdF.map(function(f){return f.toFixed(3);}),
              datasets:[{data:D.psdP,backgroundColor:bg,borderColor:'transparent',borderWidth:0,barPercentage:1.2,categoryPercentage:1}]},
            options:psdAxes(D.psdF,D.psdP,D.lfMin,el)});
        }
        function rPoincare(){ poincare(document.getElementById('rpt-poincare'),D.rr,'#1457b8',200); }
        function poincare(cv,rr,color,H){
          if(!cv||rr.length<2) return;
          var W=cv.parentElement.clientWidth-parseFloat(getComputedStyle(cv.parentElement).paddingLeft)*2||300;
          var k=Math.max(2,window.devicePixelRatio||1);
          cv.width=W*k; cv.height=H*k; cv.style.width=W+'px'; cv.style.height=H+'px';
          var c=cv.getContext('2d'); c.scale(k,k);
          var E=ext(rr),mn=E[0]*.97,mx=E[1]*1.03,side=Math.min(W-56,H-40);
          var x0=44+(W-56-side)/2,y0=H-32;
          var X=function(v){return x0+(v-mn)/(mx-mn)*side;},Y=function(v){return y0-(v-mn)/(mx-mn)*side;};
          c.fillStyle='#f7fafd'; c.fillRect(0,0,W,H);
          var raw=(mx-mn)/4,p=Math.pow(10,Math.floor(Math.log10(raw)));
          var st=[1,2,2.5,5,10].filter(function(q){return q*p>=raw;})[0]*p;
          c.font='9px JetBrains Mono,monospace'; c.strokeStyle='#d8e2f0'; c.lineWidth=.5;
          for(var v=Math.ceil(mn/st)*st;v<=mx;v+=st){
            c.beginPath(); c.moveTo(X(v),y0-side); c.lineTo(X(v),y0); c.moveTo(x0,Y(v)); c.lineTo(x0+side,Y(v)); c.stroke();
            c.fillStyle=C.t; c.textAlign='right'; c.fillText(+v.toFixed(2),x0-4,Y(v)+3);
            c.textAlign='center'; c.fillText(+v.toFixed(2),X(v),y0+11);
          }
          c.strokeRect(x0,y0-side,side,side);
          c.strokeStyle='rgba(192,120,0,.4)'; c.setLineDash([4,4]); c.lineWidth=.8;
          c.beginPath(); c.moveTo(X(mn),Y(mn)); c.lineTo(X(mx),Y(mx)); c.stroke(); c.setLineDash([]);
          c.fillStyle=color; c.globalAlpha=.4;
          var n=rr.length-1,step=Math.max(1,Math.ceil(n/6000));
          for(var i=0;i<n;i+=step){c.beginPath();c.arc(X(rr[i]),Y(rr[i+1]),n>1500?1.3:1.8,0,6.283);c.fill();}
          c.globalAlpha=1; c.fillStyle=C.t; c.textAlign='center';
          c.fillText('RR n (ms)',x0+side/2,H-6);
          c.save(); c.translate(x0-34,y0-side/2); c.rotate(-1.5708); c.fillText('RR n+1 (ms)',0,0); c.restore();
        }
        // ── Per-window chart rendering ──────────────────────────────────────
        function fmtN(v, d) { return (v == null || isNaN(v)) ? '—' : (+v).toFixed(d || 1); }

        function txt(v) { return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;'); }

        function buildWinCharts() {
          var container = document.getElementById('win-charts-container');
          if (!container || !D.winData || !D.winData.length || typeof Chart === 'undefined') return;

          D.winData.forEach(function(w, wi) {
            if (!w.rr || !w.rr.length) return;
            var hasPSD = !!(w.psdF && w.psdF.length);

            // ── Metrics bar definition ─────────────────────────────────────
            var kMetrics = [
              { label:'SDNN',     val: fmtN(w.sdnn,  1), unit:'ms'   },
              { label:'RMSSD',    val: fmtN(w.rmssd, 1), unit:'ms'   },
              { label:'pNN50',    val: fmtN(w.pnn50, 1), unit:'%'    },
              { label:'LF/HF',    val: fmtN(w.lfhf,  2), unit:'razón'},
              { label:'SD1',      val: fmtN(w.sd1,   1), unit:'ms'   },
              { label:'SampEn',   val: fmtN(w.sampen,2), unit:'' }
            ];

            // ── Build card HTML ────────────────────────────────────────────
            var card = document.createElement('div');
            card.className = 'win-card';

            // Header
            var hdr = document.createElement('div');
            hdr.className = 'win-card-hdr';
            hdr.style.background = 'linear-gradient(135deg,#09253f 0%,' + w.color + ' 100%)';
            hdr.innerHTML =
              '<span class="win-card-hdr-dot" style="background:' + w.color + '"></span>' +
              '<span>' + txt(w.label) + '</span>' +
              '<span class="win-card-hdr-meta">' +
                (w.beats || w.rr.length) + ' latidos · ' +
                fmtN(w.dur, 2) + ' min' +
              '</span>';
            card.appendChild(hdr);

            // Row 1: full-width tacogram
            var tacBlock = document.createElement('div');
            tacBlock.className = 'win-chart-block';
            tacBlock.innerHTML =
              '<div class="win-chart-label">Tacograma</div>' +
              '<div style="position:relative;height:175px"><canvas id="rwt-' + wi + '"></canvas></div>';
            card.appendChild(tacBlock);

            // Row 2: Poincaré + PSD side by side
            var pair = document.createElement('div');
            pair.className = 'win-chart-pair';
            pair.innerHTML =
              '<div class="win-chart-pair-item">' +
                '<div class="win-chart-label">Diagrama de Poincaré</div>' +
                '<canvas id="rwp-' + wi + '" style="display:block;width:100%;height:220px"></canvas>' +
              '</div>' +
              '<div class="win-chart-pair-item">' +
                '<div class="win-chart-label">Densidad espectral de potencia' +
                  (hasPSD ? '' : '') + '</div>' +
                (hasPSD
                  ? '<div style="position:relative;height:220px"><canvas id="rwf-' + wi + '"></canvas></div>'
                  : '<div style="height:220px;display:flex;align-items:center;justify-content:center;' +
                      'font-size:11px;color:#b0baca">Hacen falta 30 latidos o más</div>'
                ) +
              '</div>';
            card.appendChild(pair);

            // Row 3: metrics bar
            var mBar = document.createElement('div');
            mBar.className = 'win-metrics-bar';
            mBar.innerHTML = kMetrics.map(function(m) {
              var isNd = m.val === '—';
              return '<div class="wm-item">' +
                '<div class="wm-label">' + m.label + '</div>' +
                '<div class="wm-val' + (isNd ? ' wm-nd' : '') + '">' + m.val + '</div>' +
                '<div class="wm-unit">' + (isNd ? '—' : m.unit) + '</div>' +
              '</div>';
            }).join('');
            card.appendChild(mBar);

            container.appendChild(card);
          });

          // Render all charts after DOM elements exist
          requestAnimationFrame(function() {
            D.winData.forEach(function(w, wi) {
              if (!w.rr || !w.rr.length) return;
              try { rWinTacho(wi, w); }    catch(e) { console.warn('win tacho', e); }
              try { rWinPoincare(wi, w); } catch(e) { console.warn('win poincaré', e); }
              if (w.psdF && w.psdF.length)
                try { rWinPSD(wi, w); }    catch(e) { console.warn('win psd', e); }
            });
          });
        }
        buildWinCharts();

        function rWinTacho(wi, w) {
          var el = document.getElementById('rwt-' + wi);
          if (!el) return;
          new Chart(el, {
            type: 'line',
            data: {
              labels: w.rr.map(function(_, i) { return i + 1; }),
              datasets: [{
                data: w.rr, borderColor: w.color, borderWidth: 1.3,
                pointRadius: 0, fill: false, tension: 0
              }]
            },
            options: Object.assign({}, ax(
              { title: { display: true, text: 'Latido', color: C.t, font: { size: 11 } } },
              { title: { display: true, text: 'RR (ms)', color: C.t, font: { size: 11 } } }
            ), {
              plugins: { legend: { display: false }, tooltip: {
                enabled: true, backgroundColor: '#fff',
                borderColor: '#d8e2f0', borderWidth: 1,
                titleColor: '#1a2535', bodyColor: '#4a5e78', padding: 6,
                callbacks: {
                  title: function(ctx) { return 'Latido ' + (ctx[0].dataIndex + 1); },
                  label: function(ctx) { return 'RR: ' + Math.round(ctx.raw) + ' ms'; }
                }
              }}
            })
          });
        }

        function rWinPoincare(wi, w) { poincare(document.getElementById('rwp-' + wi), w.rr, w.color, 220); }

        function rWinPSD(wi, w) {
          var el = document.getElementById('rwf-' + wi);
          if (!el) return;
          var bg = w.psdF.map(function(f) {
            if (f >= w.vlfMin && f < w.vlfMax) return 'rgba(21,88,160,.60)';
            if (f >= w.lfMin  && f < w.lfMax)  return 'rgba(192,120,0,.60)';
            if (f >= w.hfMin  && f < w.hfMax)  return 'rgba(20,87,184,.50)';
            return 'rgba(100,120,150,.12)';
          });
          new Chart(el, {
            type: 'bar',
            data: {
              labels: w.psdF.map(function(f) { return f.toFixed(3); }),
              datasets: [{
                data: w.psdP, backgroundColor: bg,
                borderColor: 'transparent', borderWidth: 0,
                barPercentage: 1.2, categoryPercentage: 1
              }]
            },
            options: Object.assign({}, psdAxes(w.psdF, w.psdP, w.lfMin, el), { plugins: { legend: { display: false }, tooltip: {
              enabled: true, backgroundColor: '#fff',
              borderColor: '#d8e2f0', borderWidth: 1, padding: 5,
              titleColor: '#1a2535', bodyColor: '#4a5e78',
              callbacks: {
                title: function(ctx) { return w.psdF[ctx[0].dataIndex].toFixed(4) + ' Hz'; },
                label: function(ctx) { return Math.round(ctx.raw) + ' ms²/Hz'; }
              }
            }}})
          });
        }
      })();
      </script>
      </body>
      </html>`;
  },
  
  /** Tabla que compara las ventanas de una grabación, para el reporte exportado. */
  _buildWindowsReportSection(wins) {
    const valid = (wins || []).filter(w => w.analysis);
    if (!valid.length) return '';
    return `
      <div class="sec">
        <div class="sec-title"><span class="sec-title-bar"></span>Comparación entre ventanas</div>
        <div style="overflow-x:auto">
          <table class="mt wt">
            <thead><tr><th>Métrica</th><th>Unidad</th>${valid.map(w =>
              `<th><span class="wt-dot" style="background:${safeColor(w.color)}"></span>${esc(w.label)}</th>`).join('')}</tr></thead>
            <tbody>${METRIC_ROWS.map(([, label, unit, get]) =>
              `<tr><td class="lc">${label}</td><td class="uc">${unit}</td>${valid.map(w => `<td class="vc">${get(w.analysis)}</td>`).join('')}</tr>`).join('')}</tbody>
          </table>
        </div>
      </div>`;
  },

  _download(content, filename, type) {
    const blob = new Blob([content], { type });
    filename = filename.replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_');
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.click();
    URL.revokeObjectURL(url);
  }
};

// ===== UI MODULE =====
// ===== TABLA DE MÉTRICAS =====
// [clave en METRIC_INFO, nombre, unidad, valor]. La usan la tabla por segmentos y el reporte.
const METRIC_ROWS = (() => {
  const f = (v, d) => MathUtils.fmt(v, d), raw = v => v ?? '—';
  return [
    ['',           'Latidos',          '',     s => raw(s.beatCount)],
    ['',           'Duración',         'min',  s => f(s.durationMin, 2)],
    ['meanRR',     'RR medio',         'ms',   s => f(s.td?.mean, 1)],
    ['',           'RR mediano',       'ms',   s => raw(s.td?.medianRR)],
    ['',           'RR mínimo',        'ms',   s => raw(s.td?.minRR)],
    ['',           'RR máximo',        'ms',   s => raw(s.td?.maxRR)],
    ['sdnn',       'SDNN',             'ms',   s => f(s.td?.sdnn, 1)],
    ['rmssd',      'RMSSD',            'ms',   s => f(s.td?.rmssd, 1)],
    ['pnn50',      'pNN50',            '%',    s => f(s.td?.pnn50, 1)],
    ['pnn20',      'pNN20',            '%',    s => f(s.td?.pnn20, 1)],
    ['nn50',       'NN50',             'latidos', s => raw(s.td?.nn50)],
    ['cv',         'CV',               '%',    s => f(s.td?.cv, 2)],
    ['triIndex',   'Índice triangular', 'u.a.', s => f(s.td?.triIndex, 1)],
    ['',           'FC media',         'lpm',  s => f(s.td?.meanHR, 1)],
    ['',           'DE de la FC',      'lpm',  s => f(s.td?.sdHR, 1)],
    ['',           'FC mínima',        'lpm',  s => f(s.td?.minHR, 1)],
    ['',           'FC máxima',        'lpm',  s => f(s.td?.maxHR, 1)],
    ['vlf',        'VLF',              'ms²',  s => raw(s.fd?.vlf)],
    ['lf',         'LF',               'ms²',  s => raw(s.fd?.lf)],
    ['hf',         'HF',               'ms²',  s => raw(s.fd?.hf)],
    ['',           'Potencia total',   'ms²',  s => raw(s.fd?.total)],
    ['lfNorm',     'LF normalizada',   'n.u.', s => f(s.fd?.lfNorm, 1)],
    ['hfNorm',     'HF normalizada',   'n.u.', s => f(s.fd?.hfNorm, 1)],
    ['lfhf',       'LF/HF',            '',     s => f(s.fd?.lfhf, 3)],
    ['lfPeakF',    'Pico LF',          'Hz',   s => raw(s.fd?.lfPeakF)],
    ['hfPeakF',    'Pico HF',          'Hz',   s => raw(s.fd?.hfPeakF)],
    ['sd1',        'SD1',              'ms',   s => f(s.nl?.sd1, 1)],
    ['sd2',        'SD2',              'ms',   s => f(s.nl?.sd2, 1)],
    ['sd1sd2',     'SD1/SD2',          '',     s => f(s.nl?.sd1sd2, 3)],
    ['sampen',     'SampEn',           '',     s => f(s.nl?.sampen, 3)],
    ['apen',       'ApEn',             '',     s => f(s.nl?.apen, 3)],
    ['alpha1',     'DFA α1',           '',     s => f(s.nl?.alpha1, 3)],
    ['alpha2',     'DFA α2',           '',     s => f(s.nl?.alpha2, 3)],
    ['corrDim',    'Dimensión de correlación', '', s => f(s.nl?.corrDim, 2)],
    ['cvi',        'CVI',              '',     s => f(s.comp?.cvi, 3)],
    ['csi',        'CSI',              '',     s => f(s.comp?.csi, 2)],
    ['gsi',        'GSI',              'ms',   s => f(s.comp?.gsi, 1)],
    ['stressIndex','Índice de tensión', 'u.a.', s => f(s.comp?.stressIndex, 2)],
    ['vagusPower', 'Proporción de HF', '%',    s => f(s.comp?.vagusPower, 1)],
    ['symPower',   'Proporción de LF', '%',    s => f(s.comp?.symPower, 1)],
    ['dc',         'DC',               'ms',   s => f(s.comp?.dc, 2)],
    ['ac',         'AC',               'ms',   s => f(s.comp?.ac, 2)]
  ];
})();

const UI = {
  notify(msg, type = 'success') {
    const el = document.getElementById('notification');
    el.className = `notification ${type}`;
    document.getElementById('notifIcon').innerHTML = ico(type === 'success' ? 'check' : type === 'error' ? 'x' : 'warn');
    document.getElementById('notifMsg').textContent = msg;
    el.classList.add('show');
    clearTimeout(el._timeout);
    el._timeout = setTimeout(() => el.classList.remove('show'), type === 'success' ? 3500 : 7000);
  },

  _focusBack: [],

  openModal(id) {
    const ov = document.getElementById(id);
    if (!ov || ov.classList.contains('open')) return;
    this._focusBack.push(document.activeElement);
    ov.classList.add('open');
    (ov.querySelector('[autofocus]') || ov.querySelector('.modal'))?.focus();
  },

  closeModal(id) {
    const ov = document.getElementById(id);
    if (!ov?.classList.contains('open')) return;
    ov.classList.remove('open');
    if (id === 'reportModal') document.getElementById('reportFrame').removeAttribute('srcdoc');
    const back = this._focusBack.pop();
    if (back?.isConnected) back.focus();
  },

  /** Cierra la ventana de encima como lo haría su botón Cerrar. */
  dismissModal(ov) {
    if (ov.id === 'importModal') this.cancelImport();
    else if (ov.id === 'welcomeModal') App.closeWelcome();
    else this.closeModal(ov.id);
  },

  openImport() {
    state.importQueue = [];
    IO._updateQueueBadge();
    document.getElementById('importDetected').style.display = 'none';
    document.getElementById('importPreview').style.display = 'none';
    document.getElementById('importSettings').style.display = 'none';
    document.getElementById('importConfirmBtn').style.display = 'none';
    document.getElementById('fileInput').value = '';
    document.getElementById('importName').value = '';
    document.getElementById('importTags').value = '';
    this.openModal('importModal');
  },

  /** Cierra el modal de importación y descarta cualquier cola pendiente. */
  cancelImport() {
    state.importQueue = [];
    state.importBuffer = null;
    this.closeModal('importModal');
  },

  openMetadataModal() {
    const rec = state.currentRecording;
    if (!rec) { this.notify('Selecciona una grabación primero', 'error'); return; }
    const m = rec.metadata || {};
    ['Name','DOB','Sex','Age','Weight','Height','Id','Condition','Duration','Meds','Notes','Institution'].forEach(k => {
      const el = document.getElementById(`meta${k}`);
      if (el) el.value = m[k.toLowerCase()] || '';
    });
    const dt = document.getElementById('metaDatetime');
    if (dt) dt.value = m.datetime || '';
    this.openModal('metadataModal');
  },

  async saveMetadata() {
    const rec = state.currentRecording;
    if (!rec) return;
    rec.metadata = {};
    ['Name','DOB','Sex','Age','Weight','Height','Id','Condition','Duration','Meds','Notes','Institution'].forEach(k => {
      const el = document.getElementById(`meta${k}`);
      if (el?.value) rec.metadata[k.toLowerCase()] = el.value;
    });
    const dt = document.getElementById('metaDatetime');
    if (dt?.value) rec.metadata.datetime = dt.value;
    rec.modified = Date.now();
    await DB.put('recordings', rec);
    UI.renderLibrary();
    this.renderAnalysisHeader(rec);
    this.closeModal('metadataModal');
    this.notify('Metadatos guardados', 'success');
  },

  openFolderManager() {
    this.renderFolderList();
    this.openModal('folderModal');
  },

  openTagManager() {
    this.renderTagList();
    this.openModal('tagModal');
  },

  _managerRow(kind, item, mark) {
    return `<div class="manager-row">${mark}<span class="manager-name">${esc(item.name)}</span>
      <button class="btn btn-danger btn-sm" aria-label="Eliminar ${esc(item.name)}" onclick="App.delete${kind}('${esc(item.id)}')">${ico('trash')}</button></div>`;
  },

  renderFolderList() {
    document.getElementById('folderList').innerHTML =
      state.folders.map(f => this._managerRow('Folder', f, ico('folder'))).join('') || '<p class="muted">Todavía no tienes carpetas</p>';
  },

  renderTagList() {
    document.getElementById('tagList').innerHTML =
      state.tags.map(t => this._managerRow('Tag', t, `<span class="dot" style="background:${safeColor(t.color)}"></span>`)).join('') ||
      '<p class="muted">Todavía no tienes etiquetas</p>';
  },

  renderFolderTree() {
    const item = (id, name, icon, n) => {
      const on = (state.filters.folderId || '') === id;
      return `<button type="button" class="folder-item ${on ? 'active' : ''}" aria-pressed="${on}" onclick="App.filterByFolder('${esc(id)}')">
        ${ico(icon, 'fi-icon')}<span class="fi-name">${esc(name)}</span><span class="fi-count">${n}</span></button>`;
    };
    document.getElementById('folderTree').innerHTML = item('', 'Todas', 'home', state.recordings.length) +
      state.folders.map(f => item(f.id, f.name, 'folder', state.recordings.filter(r => r.folderId === f.id).length)).join('');
  },

  _tagButtons(tags) {
    return tags.map(t => {
      const on = state.filters.tags.some(f => String(f) === String(t.id)), c = safeColor(t.color);
      return `<button type="button" class="tag-chip ${on ? 'active' : ''}" aria-pressed="${on}" onclick="App.toggleTagFilter('${esc(t.id)}')">
        <span class="dot" style="background:${c}"></span>${esc(t.name)}</button>`;
    }).join('');
  },

  renderSidebarTags() {
    document.getElementById('sidebarTags').innerHTML = this._tagButtons(state.tags) || '<span class="muted">Sin etiquetas</span>';
  },

  renderLibrary() {
    let recs = [...state.recordings];

    // Filter
    if (state.filters.search) {
      const q = state.filters.search.toLowerCase();
      recs = recs.filter(r => r.name.toLowerCase().includes(q) ||
        (r.metadata?.name || '').toLowerCase().includes(q) ||
        (r.metadata?.id || '').toLowerCase().includes(q));
    }
    if (state.filters.folderId) recs = recs.filter(r => r.folderId === state.filters.folderId);
    if (state.filters.tags.length) {
      const activeTagStrs = state.filters.tags.map(t => String(t));
      recs = recs.filter(r =>
        activeTagStrs.some(tid => (r.tagIds || []).some(rid => String(rid) === tid))
      );
    }

    // Sort
    const sort = state.filters.sortBy;
    if (sort === 'date-desc') recs.sort((a, b) => recDate(b) - recDate(a));
    else if (sort === 'date-asc') recs.sort((a, b) => recDate(a) - recDate(b));
    else if (sort === 'name-asc') recs.sort((a, b) => a.name.localeCompare(b.name));
    else if (sort === 'sdnn-desc') recs.sort((a, b) => (b.td?.sdnn || 0) - (a.td?.sdnn || 0));

    const tfBar = document.getElementById('tagFilterBar');
    if (tfBar) tfBar.innerHTML = this._tagButtons(state.tags.slice(0, 6));

    const grid = state.libraryView === 'grid';
    document.getElementById('libraryGrid').style.display = grid || !recs.length ? '' : 'none';
    document.getElementById('libraryList').style.display = !grid && recs.length ? '' : 'none';
    if (!recs.length) {
      document.getElementById('libraryGrid').innerHTML = state.recordings.length
        ? `<div class="empty-state">${ico('search', 'ico-xl')}
            <div class="empty-state-title">Ninguna grabación coincide</div>
            <div class="empty-state-sub">Prueba con otra búsqueda o quita los filtros de carpeta y etiqueta.</div>
            <div class="empty-actions"><button class="btn btn-secondary" onclick="App.clearFilters()">Quitar filtros</button></div></div>`
        : `<div class="empty-state">${ico('heart', 'ico-xl')}
            <div class="empty-state-title">Todavía no tienes grabaciones</div>
            <div class="empty-state-sub">Importa un CSV o TXT con tus intervalos RR, o mira cómo funciona con un registro simulado.</div>
            <div class="empty-actions"><button class="btn btn-primary" onclick="UI.openImport()">Importar grabación</button>
            <button class="btn btn-secondary" onclick="App.loadExample()">Usar el registro de ejemplo</button></div></div>`;
      return;
    }
    if (grid) {
      document.getElementById('libraryGrid').innerHTML = recs.map(r => this._recordingCard(r)).join('');
    } else {
      document.getElementById('libraryListBody').innerHTML = recs.map(r =>
        `<button type="button" class="recording-row ${state.currentRecording?.id === r.id ? 'selected' : ''}" onclick="App.selectRecording('${esc(r.id)}')">
          <span class="rr-name">${esc(r.name)}</span>
          <span class="rr-patient">${esc(r.metadata?.name || '—')}</span>
          <span class="rr-date">${recDate(r).toLocaleDateString('es')}</span>
          <span class="rr-beats">${(r.cleanRR || r.rrMs)?.length || 0}</span>
          <span class="rr-sdnn">${r.td?.sdnn ?? '—'}</span>
        </button>`).join('');
    }
  },

  _recordingCard(r) {
    const td = r.td || {}, id = esc(r.id), name = esc(r.name), d = recDate(r);
    const tags = (r.tagIds || []).map(t => state.tags.find(x => String(x.id) === String(t))).filter(Boolean);
    const metric = (label, v, unit) => `<div class="rc-metric"><div class="rcm-label">${label}</div><div class="rcm-value">${v ?? '—'} ${unit}</div></div>`;
    return `<article class="recording-card ${state.currentRecording?.id === r.id ? 'selected' : ''}">
      <h3 class="rc-name"><button type="button" class="rc-open" onclick="App.selectRecording('${id}')">${name}</button></h3>
      <div class="rc-date">${d.toLocaleDateString('es')} ${d.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })}</div>
      ${r.metadata?.name ? `<div class="rc-patient">${ico('user')} ${esc(r.metadata.name)}</div>` : ''}
      <div class="rc-metrics">
        ${metric('SDNN', td.sdnn, 'ms')}${metric('RMSSD', td.rmssd, 'ms')}
        ${metric('FC media', td.meanHR, 'lpm')}${metric('Duración', td.totalDuration ? (td.totalDuration / 60).toFixed(1) : null, 'min')}
      </div>
      ${tags.length ? `<div class="rc-tags">${tags.map(t => `<span class="rc-tag"><span class="dot" style="background:${safeColor(t.color)}"></span>${esc(t.name)}</span>`).join('')}</div>` : ''}
      <div class="rc-actions">
        <button type="button" class="rc-action-btn" onclick="IO.exportCSV(state.recordings.find(x => x.id === '${id}'))" title="Exportar CSV" aria-label="Exportar ${name} como CSV">${ico('export')}</button>
        <button type="button" class="rc-action-btn" onclick="App.deleteRecording('${id}')" title="Eliminar" aria-label="Eliminar ${name}">${ico('trash')}</button>
      </div>
    </article>`;
  },

  renderAnalysisHeader(rec) {
    const m = rec.metadata || {};
    const td = rec.td || {};
    document.getElementById('analyzeTitle').textContent = rec.name;
    document.getElementById('analyzeSub').textContent = [
      m.name || null,
      m.condition ? m.condition : null,
      `${(rec.cleanRR || rec.rrMs)?.length || 0} latidos`,
      td.totalDuration ? `${(td.totalDuration / 60).toFixed(1)} min` : null,
      recDate(rec).toLocaleDateString('es')
    ].filter(Boolean).join(' · ');
  },

  renderAnalysis(rec) {
    if (!rec) return;
    this.renderAnalysisHeader(rec);
  
    // Ensure windows array exists
    if (!rec.windows) rec.windows = [];
  
    const rr = rec.cleanRR || rec.rrMs;
    const open = WindowMgr.getActive();
    if (!open) state.activeWindowId = null;
    this.renderAnalysisMetrics(rec);   // left panel
    if (open) this.renderWindowMetrics(open);
    this.renderAnalysisCenter(rec, rr); // center panel
  },
  
  renderAnalysisMetrics(rec) {
    const { td, fd, nl, comp } = rec;
    const leftEl = document.getElementById('analyzeLeft');
    leftEl.innerHTML = `
      <div id="windowsPanelContainer"></div>
      <div id="mainMetricsContainer">${this._buildMetricsPanel(td, fd, nl, comp)}</div>
    `;
    this.renderWindowsPanel();
  },
  
  /** Panel plegable. El navegador recuerda abierto o cerrado mientras dure la sesión. */
  _closedPanels: new Set(),
  _panel(id, icon, title, body, extra = '') {
    return `<details class="metric-panel" ${this._closedPanels.has(id) ? '' : 'open'}
        ontoggle="UI._closedPanels[this.open ? 'delete' : 'add']('${id}')">
      <summary class="mp-header">${ico(icon)}<span class="mp-title">${title}</span>${extra}<span class="mp-toggle" aria-hidden="true"></span></summary>
      <div class="mp-body">${body}</div></details>`;
  },

  renderWindowsPanel() {
    const el = document.getElementById('windowsPanelContainer');
    if (!el) return;
    const wins = WindowMgr.getAll(), adding = state.windowMode;
    const total = (state.currentRecording?.td?.totalDuration || 0) / 60;
    const chips = wins.map(w => {
      const id = esc(w.id), name = esc(w.label), c = safeColor(w.color), on = w.id === state.activeWindowId;
      return `<div class="window-chip ${on ? 'active' : ''}" data-wid="${id}" style="--wc:${c}">
        <span class="dot" style="background:${c}"></span>
        <button type="button" class="window-chip-label" aria-pressed="${on}" onclick="WindowMgr.setActive('${id}')">${name}</button>
        <span class="window-chip-meta">${plural(w.analysis?.beatCount ?? w.endBeat - w.startBeat + 1, 'latido', 'latidos')}, ${w.analysis?.durationMin?.toFixed(1) ?? '?'} min</span>
        <button type="button" class="mini-btn" onclick="WindowMgr.startRename('${id}')" title="Cambiar nombre" aria-label="Cambiar el nombre de ${name}">${ico('edit')}</button>
        <button type="button" class="mini-btn" onclick="WindowMgr.delete('${id}')" title="Eliminar" aria-label="Eliminar ${name}">${ico('x')}</button>
      </div>`;
    }).join('');
    el.innerHTML = this._panel('windows', 'range', 'Ventanas de análisis', `
      <div class="window-tools">
        <button class="btn btn-sm ${adding ? 'btn-secondary' : 'btn-primary'}" onclick="WindowMgr.toggleAddMode()">${adding ? 'Cancelar' : '+ Nueva ventana'}</button>
        ${wins.length ? `<button class="btn btn-secondary btn-sm" onclick="WindowMgr.clearAll()">Eliminar todas</button>` : ''}
      </div>
      ${adding ? `<form class="window-form" onsubmit="event.preventDefault();WindowMgr.createFromForm(this)">
        <p class="muted">Arrastra sobre el tacograma o escribe los minutos.</p>
        <label>Desde <input class="form-input" name="from" type="number" min="0" max="${total.toFixed(2)}" step="any" value="0" required></label>
        <label>Hasta <input class="form-input" name="to" type="number" min="0" step="any" value="${Math.min(5, total).toFixed(1)}" required></label>
        <button class="btn btn-primary btn-sm">Crear</button></form>` : ''}
      <div id="windowChipsList">${chips || (adding ? '' : '<p class="muted">Separa el registro en tramos, por ejemplo reposo, ejercicio y recuperación, y compáralos.</p>')}</div>`,
      wins.length ? `<span class="muted">${wins.length}</span>` : '');
  },

  renderWindowMetrics(win) {
    const el = document.getElementById('mainMetricsContainer');
    if (!el || !win?.analysis) return;
    const { td, fd, nl, comp } = win.analysis;
    el.innerHTML = `<div class="win-metrics-header"><span class="dot" style="background:${safeColor(win.color)}"></span>
      <strong>${esc(win.label)}</strong>
      <button class="btn btn-secondary btn-sm" onclick="UI.restoreFullRecording()">Ver registro completo</button></div>` +
      this._buildMetricsPanel(td, fd, nl, comp);
  },

  renderAnalysisCenter(rec, rr) {
    const center = document.getElementById('analyzeCenter');
    if (!center) return;
    const td = rec.td || {};
  
    center.innerHTML = `
      <!-- Interactive tachogram -->
      <div style="margin-bottom:12px" class="chart-card">
        <div class="chart-card-header" style="justify-content:space-between">
          <span class="chart-card-title">Tacograma</span>
          <span class="chart-card-sub">${rr?.length ?? 0} latidos · ${td.totalDuration ? (td.totalDuration/60).toFixed(1) : '?'} min</span>
        </div>
        <div class="chart-body" style="padding:8px">
          <div style="position:relative;height:160px;width:100%">
            <canvas id="tachogramInteractive" class="${state.windowMode ? 'mode-add' : ''}" style="width:100%;height:160px" role="img" aria-label="Tacograma: intervalo RR de cada latido"></canvas>
          </div>
        </div>
      </div>
  
      <!-- Standard charts grid -->
      <div class="charts-grid">
        <div class="chart-card"><div class="chart-card-header"><span class="chart-card-title">Histograma de RR</span></div>
          <div class="chart-body"><div class="chart-container" style="height:140px"><canvas id="histChart" role="img" aria-label="Histograma de los intervalos RR"></canvas></div></div></div>
        <div class="chart-card"><div class="chart-card-header"><span class="chart-card-title">Diferencias sucesivas (ΔRR)</span></div>
          <div class="chart-body"><div class="chart-container" style="height:140px"><canvas id="diffHistChart" role="img" aria-label="Histograma de las diferencias entre intervalos RR sucesivos"></canvas></div></div></div>
      </div>
      <div class="chart-row" style="margin-bottom:12px">
        <div class="chart-card"><div class="chart-card-header">
            <span class="chart-card-title">Densidad espectral de potencia</span>
            <button type="button" class="btn btn-secondary btn-sm" id="psdScaleBtn" hidden onclick="Charts.togglePSDScale()">Ver VLF completa</button>
            <div class="band-legend"><span><i style="background:#6488FF"></i>VLF</span><span><i style="background:#FFA020"></i>LF</span><span><i style="background:#00B2C6"></i>HF</span></div>
          </div>
          <div class="chart-body"><div class="chart-container" style="height:220px"><canvas id="psdChart" role="img" aria-label="Densidad espectral de potencia"></canvas></div></div></div>
        <div class="chart-card"><div class="chart-card-header"><span class="chart-card-title">Diagrama de Poincaré</span></div>
          <div class="chart-body" style="display:flex;align-items:center;justify-content:center">
            <canvas id="poincareCanvas" style="width:100%;height:220px" role="img" aria-label="Diagrama de Poincaré"></canvas>
          </div></div>
      </div>
  
      <!-- Non-stationary / Dynamic analysis -->
      <div class="chart-card" style="margin-bottom:16px">
        <div class="chart-card-header"><span class="chart-card-title">Cambios a lo largo del registro</span></div>
        <div class="dynamic-tabs" id="dynamicTabBar">
          ${[['sliding', 'Ventana deslizante'], ['segments', 'Segmentos'], ['prsa', 'PRSA']].map(([k,l]) =>
            `<button type="button" class="dtab-btn ${state.dynamicTab===k?'active':''}" data-tab="${k}" aria-pressed="${state.dynamicTab===k}"
              onclick="UI.switchDynamicTab('${k}')">${l}</button>`).join('')}
        </div>
        <div id="dynamicTabContent" style="min-height:220px"></div>
      </div>
    `;
  
    // Render all charts after DOM is ready
    requestAnimationFrame(() => {
      if (rr) App._redrawAnalysis();
      UI.switchDynamicTab(state.dynamicTab);
    });
  },
  
  switchDynamicTab(tab) {
    state.dynamicTab = tab;
    document.querySelectorAll('.dtab-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.tab === tab);
      b.setAttribute('aria-pressed', String(b.dataset.tab === tab));
    });
    this._renderDynamicTab(tab);
  },
  
  _renderDynamicTab(tab) {
    const el = document.getElementById('dynamicTabContent');
    if (!el) return;
    const rec = state.currentRecording;
    if (!rec) { el.innerHTML = '<div style="padding:16px;color:var(--text-muted)">Sin grabación</div>'; return; }
    const rr = rec.cleanRR || rec.rrMs;
    if (!rr?.length) return;
  
    if (tab === 'sliding') {
      const data = NonStationary.sliding(rr);
      if (!data.length) { el.innerHTML = `<div class="muted" style="padding:14px">El registro es muy corto para la ventana deslizante: necesita más de ${state.settings.slidingWinBeats} latidos</div>`; return; }
      el.innerHTML = `
        <div style="padding:10px 14px">
          <div style="font-size:11px;color:var(--text-muted);margin-bottom:8px">
            Cada punto resume ${state.settings.slidingWinBeats} latidos y avanza de a ${state.settings.slidingStepBeats}.
          </div>
          <div class="sliding-grid">
            <div><div style="font-size:11px;color:var(--text-dim);margin-bottom:4px">SDNN (ms)</div>
                 <div class="chart-container" style="height:100px"><canvas id="slidSDNN"></canvas></div></div>
            <div><div style="font-size:11px;color:var(--text-dim);margin-bottom:4px">RMSSD (ms)</div>
                 <div class="chart-container" style="height:100px"><canvas id="slidRMSSD"></canvas></div></div>
            <div><div style="font-size:11px;color:var(--text-dim);margin-bottom:4px">FC media (lpm)</div>
                 <div class="chart-container" style="height:100px"><canvas id="slidHR"></canvas></div></div>
            <div><div style="font-size:11px;color:var(--text-dim);margin-bottom:4px">pNN50 (%)</div>
                 <div class="chart-container" style="height:100px"><canvas id="slidPNN50"></canvas></div></div>
          </div>
        </div>`;
      requestAnimationFrame(() => {
        Charts.renderSlidingLine('slidSDNN',  data, 'sdnn',   'ms',  Charts.accent());
        Charts.renderSlidingLine('slidRMSSD', data, 'rmssd',  'ms',  Charts.accent());
        Charts.renderSlidingLine('slidHR',    data, 'meanHR', 'lpm', Charts.secondary());
        Charts.renderSlidingLine('slidPNN50', data, 'pnn50',  '%',   '#6488FF');
      });
  
    } else if (tab === 'segments') {
      const wins = WindowMgr.getAll();

      // Build unified segment list: windows if defined, else auto-split
      let segs;
      if (wins.length) {
        segs = wins.map(w => {
          const seg  = rr.slice(w.startBeat, w.endBeat + 1);
          const td   = w.analysis?.td   || HRV.timeDomain(seg);
          const fd   = w.analysis?.fd   || HRV.frequencyDomain(seg);
          const nl   = w.analysis?.nl   || HRV.nonLinear(seg);
          const comp = w.analysis?.comp || HRV.composite(td, fd, nl, seg);
          return {
            label: w.label, color: w.color,
            beatCount:   w.analysis?.beatCount   ?? seg.length,
            durationMin: w.analysis?.durationMin ?? MathUtils.sum(seg) / 60000,
            td, fd, nl, comp
          };
        });
      } else {
        segs = NonStationary.autoSegment(rr, 3).map(s => ({
          ...s, color: null,
          beatCount: s.end - s.start,
          comp: HRV.composite(s.td, s.fd, s.nl, rr.slice(s.start, s.end))
        }));
      }

      el.innerHTML = `
        <div style="padding:10px 14px">
          <p class="muted" style="margin-bottom:10px">${wins.length
            ? 'Métricas de cada ventana que definiste.'
            : 'El registro dividido en tres partes iguales. Si defines ventanas de análisis, aquí se comparan ellas.'}</p>
          <div class="table-scroll" tabindex="0" role="region" aria-label="Métricas por segmento">
            <table class="seg-table">
              <thead><tr><th scope="col">Métrica</th><th scope="col">Unidad</th>${segs.map(x =>
                `<th scope="col">${x.color ? `<span class="dot" style="background:${safeColor(x.color)}"></span> ` : ''}${esc(x.label)}</th>`).join('')}</tr></thead>
              <tbody>${METRIC_ROWS.map(([, label, unit, get]) =>
                `<tr><th scope="row">${label}</th><td>${unit}</td>${segs.map(x => `<td class="num">${get(x)}</td>`).join('')}</tr>`).join('')}</tbody>
            </table>
          </div>
        </div>`;

    } else if (tab === 'prsa') {
      const prsa = NonStationary.prsa(rr);
      const fmt  = MathUtils.fmt;
      el.innerHTML = prsa ? `
        <div style="padding:10px 14px">
          <div class="prsa-metrics">
            <div class="prsa-metric">
              <div class="pm-val" style="color:var(--secondary)">${fmt(prsa.DC, 2)} ms</div>
              <div class="pm-label">DC, capacidad de desaceleración ${_miInfo('dc')}</div>
            </div>
            <div class="prsa-metric">
              <div class="pm-val">${fmt(prsa.AC, 2)} ms</div>
              <div class="pm-label">AC, capacidad de aceleración ${_miInfo('ac')}</div>
            </div>
          </div>
          <div class="prsa-grid">
            <div><div class="chart-container" style="height:170px"><canvas id="prsaDecChart"></canvas></div></div>
            <div><div class="chart-container" style="height:170px"><canvas id="prsaAccChart"></canvas></div></div>
          </div>
          <div style="font-size:10px;color:var(--text-muted);margin-top:8px">
            Promedio de la señal alineada en cada desaceleración y cada aceleración, con ${prsa.L} latidos a cada lado (Bauer y cols., 2006). Los cortes de riesgo publicados son de Holter de 24 h y no se aplican a registros cortos.
          </div>
        </div>`
        : `<div style="padding:14px;font-size:12px;color:var(--text-muted)">PRSA necesita al menos 120 latidos</div>`;
      if (prsa) requestAnimationFrame(() => Charts.renderPRSACurves(prsa));
    }
  },

  _buildMetricsPanel(td, fd, nl, comp) {
    const all = { td, fd, nl, comp };
    const row = Object.fromEntries(METRIC_ROWS.map(x => [x[1], x]));
    const item = (name, cls = '') => {
      const [key, label, unit, get] = row[name], v = get(all);
      if (v === '—') return '';
      return `<div class="metric-item ${cls}"><div class="mi-label">${label} ${key ? _miInfo(key) : ''}</div><div class="mi-value">${v}</div><div class="mi-unit">${unit || '&nbsp;'}</div></div>`;
    };
    const extra = (key, label, v) => v == null ? '' :
      `<div class="metric-item"><div class="mi-label">${label} ${_miInfo(key)}</div><div class="mi-value">${MathUtils.fmt(v, 1)}</div><div class="mi-unit">ms</div></div>`;
    const grid = html => `<div class="metric-grid">${html}</div>`;
    const list = (...names) => names.map(n => item(n)).join('');
    let html = '';
    if (td) html += this._panel('td', 'clock', 'Dominio del tiempo', grid(
      item('RMSSD', 'mi-key') + item('SDNN', 'mi-key') +
      list('RR medio', 'FC media', 'pNN50', 'pNN20', 'NN50', 'CV', 'FC mínima', 'FC máxima', 'DE de la FC', 'RR mínimo', 'RR máximo', 'Índice triangular') +
      extra('sdann', 'SDANN', td.sdann) + extra('sdnni', 'Índice SDNN', td.sdnni)));
    if (fd) html += this._panel('fd', 'spectrum', 'Dominio de la frecuencia', grid(
      item('LF', 'mi-lf') + item('HF', 'mi-hf') + item('VLF', 'mi-vlf') +
      list('Potencia total', 'LF normalizada', 'HF normalizada', 'LF/HF', 'Pico LF', 'Pico HF')));
    if (nl) html += this._panel('nl', 'spiral', 'No lineales', grid(
      list('SD1', 'SD2', 'SD1/SD2', 'SampEn', 'ApEn', 'DFA α1', 'DFA α2', 'Dimensión de correlación')));
    if (comp) html += this._panel('comp', 'scale', 'Índices compuestos', grid(
      list('CVI', 'CSI', 'GSI', 'Índice de tensión', 'Proporción de HF', 'Proporción de LF', 'DC', 'AC')));
    return html || '<div class="empty-state"><div class="empty-state-title">Sin métricas</div></div>';
  },

  restoreFullRecording() {
    state.activeWindowId = null;
    this.renderAnalysisMetrics(state.currentRecording);
    requestAnimationFrame(() => App._redrawAnalysis());
  },

   openDataExportModal() {
     const rec = state.currentRecording;
     if (!rec) { this.notify('Selecciona una grabación primero', 'error'); return; }
     this.openModal('dataExportModal');
   },
 

  openReportModal() {
    if (!state.currentRecording) { this.notify('Selecciona una grabación primero', 'error'); return; }
    this.openModal('reportModal');
    this._renderReport();
  },

  /** La vista previa es el mismo archivo que se descarga. */
  _renderReport() {
    document.getElementById('reportClinicalToggle').setAttribute('aria-checked', String(state.reportClinical));
    document.getElementById('reportFrame').srcdoc = IO._buildStandaloneReportHTML(state.currentRecording);
  },

  /** Con interpretación: agrega cómo leer cada métrica. Sin ella: valor y referencia. */
  toggleReportClinical() {
    state.reportClinical = !state.reportClinical;
    this._renderReport();
  },

  printReport() { document.getElementById('reportFrame').contentWindow.print(); },

  switchExportTab(name, btn) {
    document.querySelectorAll('.tab-btn').forEach(b => { b.classList.toggle('active', b === btn); b.setAttribute('aria-pressed', String(b === btn)); });
    document.querySelectorAll('.tab-content').forEach(t => t.classList.remove('active'));
    document.getElementById(`exportTab${name.charAt(0).toUpperCase() + name.slice(1)}`)?.classList.add('active');
    if (name === 'single') this.renderExportCards();
  },

  renderExportCards() {
    const rec = state.currentRecording;
    const container = document.getElementById('exportCards');
    if (!container) return;
    if (!rec) {
      container.innerHTML = `<div class="empty-state">${ico('folder', 'ico-xl')}<div class="empty-state-title">No hay una grabación abierta</div>
        <div class="empty-state-sub">Abre una desde la biblioteca, o exporta varias a la vez en la pestaña Varias grabaciones.</div>
        <div class="empty-actions"><button class="btn btn-primary" onclick="App.switchView('library')">Ir a la biblioteca</button></div></div>`;
      return;
    }
    const card = (icon, title, sub, action) => `<button type="button" class="export-card" onclick="${action}">
      ${ico(icon, 'ico-lg')}<span class="export-card-title">${title}</span><span class="export-card-sub">${sub}</span></button>`;
    container.innerHTML =
      card('doc', 'Reporte', 'Tablas y gráficos listos para guardar o imprimir', 'UI.openReportModal()') +
      card('grid', 'Métricas en CSV', 'Todas las métricas, también las de cada ventana', 'IO.exportMetricsCSV(state.currentRecording)') +
      card('wave', 'Intervalos RR', 'CSV o TXT con las columnas que elijas', 'UI.openDataExportModal()') +
      card('box', 'Todo en JSON', 'Intervalos, métricas, ventanas y metadatos', 'IO.exportJSON(state.currentRecording)');
  },

  updateBatchFilters() {
    const mode = document.getElementById('batchMode')?.value || 'all';
    const show = (id, v) => { const el = document.getElementById(id); if (el) el.style.display = v ? '' : 'none'; };
    show('batchFolderGroup',     mode === 'folder');
    show('batchIndividualGroup', mode === 'individual');
    show('batchFilterGroup',     mode === 'filter');

    if (mode === 'folder') {
      const sel = document.getElementById('batchFolder');
      if (sel) sel.innerHTML = state.folders.length
        ? state.folders.map(f =>
            `<option value="${esc(f.id)}">${esc(f.name)} (${state.recordings.filter(r => r.folderId === f.id).length})</option>`
          ).join('')
        : '<option value="">Todavía no tienes carpetas</option>';
    }
    if (mode === 'individual') {
      const list = document.getElementById('batchRecordingList');
      if (list) list.innerHTML = state.recordings.length
        ? state.recordings.map(r =>
            `<label class="batch-row"><input type="checkbox" value="${esc(r.id)}" onchange="UI._updateBatchPreview()">
              <span>${esc(r.name)}</span><span class="muted">${plural((r.cleanRR || r.rrMs)?.length ?? 0, 'latido', 'latidos')}</span></label>`).join('')
        : '<p class="muted" style="padding:10px">Todavía no tienes grabaciones</p>';
    }
    if (mode === 'filter') {
      const tagSel = document.getElementById('batchTagFilter');
      if (tagSel) tagSel.innerHTML = '<option value="">Cualquier etiqueta</option>' +
        state.tags.map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('');
      const foldSel = document.getElementById('batchFilterFolder');
      if (foldSel) foldSel.innerHTML = '<option value="">Todas las carpetas</option>' +
        state.folders.map(f => `<option value="${esc(f.id)}">${esc(f.name)}</option>`).join('');
    }
    this._updateBatchPreview();
  },

  _updateBatchPreview() {
    const el = document.getElementById('batchPreview');
    if (!el) return;
    const recs = IO._getBatchRecordings();
    el.textContent = recs.length ? `Se exportan ${plural(recs.length, 'grabación', 'grabaciones')}` : 'Ninguna grabación cumple esas condiciones';
  },

  updateStorageInfo() {
    document.getElementById('storageInfo').textContent = `${plural(state.recordings.length, 'grabación', 'grabaciones')} en este navegador`;
  }
};

// ===== MAIN APP =====
const App = {
  async init() {
    try {
      await DB.open();
      await this.loadAll();
      this.bindEvents();
      // Show welcome popup for first-time users
      try {
        if (!localStorage.getItem('hrv_welcomed')) {
          UI.openModal('welcomeModal');
        }
      } catch {}
    } catch(e) {
      console.error('Init error:', e);
      const c = document.getElementById('content');
      c.innerHTML = `<div class="empty-state" style="grid-column:1/-1">${ico('warn', 'ico-xl')}
        <div class="empty-state-title">No pude abrir el almacenamiento del navegador</div>
        <div class="empty-state-sub">HRV Studio guarda tus registros en este navegador. Suele fallar en ventanas privadas o cuando el sitio tiene bloqueado el almacenamiento. Prueba en una ventana normal y recarga la página.</div>
        <div class="empty-actions"><button class="btn btn-primary" onclick="location.reload()">Recargar</button></div></div>`;
    }
  },

  async loadAll() {
    await this.loadFolders();    // must precede renderLibrary
    await this.loadTags();       // must precede renderLibrary (tag filter bar)
    await this.loadRecordings(); // renderLibrary now has full state.tags + state.folders
    await this.loadSettings();
  },

  async loadRecordings() {
    state.recordings = await DB.getAll('recordings');
    for (const rec of state.recordings) {
      if (rec.formulas === FORMULAS) continue;
      const rr = rec.cleanRR || rec.rrMs;
      HRV.updateSaved(rec, rr);
      for (const w of (rec.windows || [])) HRV.updateSaved(w.analysis, rr?.slice(w.startBeat, w.endBeat + 1));
      rec.formulas = FORMULAS;
      await DB.put('recordings', rec);
    }
    UI.renderFolderTree();
    UI.renderLibrary();
    UI.updateStorageInfo();
  },

  async loadFolders() {
    state.folders = await DB.getAll('folders');
    UI.renderFolderTree();
  },

  async loadTags() {
    state.tags = await DB.getAll('tags');
    UI.renderSidebarTags();
  },

  async loadSettings() {
    const settings = await DB.getAll('settings');
    for (const s of settings) {
      if (s.key in state.settings) state.settings[s.key] = s.value;
    }
    // Apply theme
    const themeVal = settings.find(s => s.key === 'theme');
    if (themeVal) this.applyTheme(themeVal.value);
    // Reflect persisted values in the Settings form (bands, SampEn, unit…)
    this._syncSettingsInputs();
  },

  /** Refleja state.settings en los campos del panel de Ajustes. Se llama tras
   *  cargar la configuración persistida, para que los inputs no queden
   *  mostrando siempre los valores por defecto del HTML. */
  _syncSettingsInputs() {
    const fields = ['vlfMin', 'vlfMax', 'lfMin', 'lfMax', 'hfMin', 'hfMax', 'sampEnM', 'sampEnR'];
    for (const key of fields) {
      const el = document.getElementById(key);
      if (el) el.value = state.settings[key];
    }
  },

  async saveSetting(key, value) {
    state.settings[key] = value;
    await DB.put('settings', { key, value });
  },

  /** Persiste un ajuste numérico de análisis HRV (bandas espectrales, SampEn
   *  m/r) y refresca de inmediato el análisis de la grabación activa — estos
   *  valores alteran directamente los cálculos de frecuencia y no-linealidad,
   *  así que dejarlos "guardados pero sin aplicar" sería confuso. */
  async updateHRVSetting(key, value) {
    const num = parseFloat(value), next = { ...state.settings, [key]: num };
    const bad = !(num > 0) ? 'Escribe un número mayor que 0'
      : ['vlf', 'lf', 'hf'].some(b => next[b + 'Min'] >= next[b + 'Max']) ? 'El límite inferior de la banda tiene que ser menor que el superior'
      : key === 'sampEnM' && (num % 1 || num > 4) ? 'm tiene que ser un entero entre 1 y 4'
      : key === 'sampEnR' && num > 1 ? 'r tiene que ser menor que 1' : '';
    if (bad) { UI.notify(bad, 'error'); this._syncSettingsInputs(); return; }
    await this.saveSetting(key, num);
    this.refreshCurrentAnalysis();
    UI.notify('Ajuste guardado', 'success');
  },

  /** Recalcula fd/nl/comp de la grabación activa y de sus ventanas con los
   *  ajustes actuales, y vuelve a renderizar si la vista de análisis está
   *  abierta. No toca el resto de la biblioteca: recalcular todo sería
   *  costoso e innecesario, ya que cada grabación se refresca sola al
   *  seleccionarla (ver el fix de App.selectRecording más abajo). */
  refreshCurrentAnalysis() {
    const rec = state.currentRecording;
    if (!rec) return;
    const rr = rec.cleanRR || rec.rrMs;
    if (!rr) return;
    rec.fd   = HRV.frequencyDomain(rr);
    rec.nl   = HRV.nonLinear(rr);
    rec.comp = HRV.composite(rec.td, rec.fd, rec.nl, rr);
    for (const w of (rec.windows || [])) w.analysis = WindowMgr._analyze(w);
    if (state.currentView === 'analyze') UI.renderAnalysis(rec);
  },

  /** Hay cambios de limpieza sin guardar: pregunta antes de perderlos. */
  _leaveClean() {
    return state.currentView !== 'clean' || !Clean.dirty ||
      confirm('Tienes cambios de limpieza sin guardar. ¿Salir y descartarlos?');
  },

  switchView(view) {
    if (view === state.currentView && view === 'clean') return;
    if (!this._leaveClean()) return;
    if (state.currentView === 'clean') state.cleanHistory = [];
    state.currentView = view;
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    document.getElementById(`view-${view}`)?.classList.add('active');
    document.querySelectorAll('.nav-btn').forEach(b => {
      const on = b.dataset.view === view;
      b.classList.toggle('active', on);
      on ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current');
    });
    document.getElementById('content').scrollTop = 0;

    // Close sidebar drawer on mobile when navigating
    if (window.innerWidth <= 768) this.closeSidebar();

    if (view === 'clean') {
      const has = !!state.currentRecording;
      document.getElementById('cleanEmpty').hidden = has;
      document.getElementById('cleanChart').style.display = has ? '' : 'none';
      document.querySelectorAll('#view-clean .clean-tools button, #view-clean .clean-tools input, [id^="cleanMode"]').forEach(el => { el.disabled = !has; });
      Clean.init();
      if (window.innerWidth <= 768) {
        this.switchCleanTab(state.mobileCleanTab || 'chart');
      }
    }

    if (view === 'analyze') {
      if (state.currentRecording) {
        requestAnimationFrame(() => UI.renderAnalysis(state.currentRecording));
      }
      // Apply last-used mobile tab (default: metrics)
      if (window.innerWidth <= 768) {
        this.switchAnalyzeTab(state.mobileAnalyzeTab || 'metrics');
      }
    }
    if (view === 'export') {
      const rec = state.currentRecording;
      document.getElementById('exportRecordingName').textContent = rec ? `Grabación abierta: ${rec.name}` : 'Descarga tus resultados o una copia de seguridad';
      UI.renderExportCards();
      UI.updateBatchFilters(); // Rellena listas y preview con el estado actual
    }
  },

  goHome() { this.switchView('library'); },

  selectRecording(id) {
    const rec = state.recordings.find(r => r.id === id);
    if (!rec || !this._leaveClean()) return;
    state.cleanHistory = [];
    // Always recompute fd/nl/comp fresh — prevents NaN from DB-stored stale
    // spectral data and picks up any HRV setting changed since import.
    // rrMs MUST be passed to composite(): without it, stressIndex/dc/ac are
    // silently dropped (their internal guards require rrMs.length).
    const rr = rec.cleanRR || rec.rrMs;
    if (rr) {
      rec.fd   = HRV.frequencyDomain(rr);
      rec.nl   = HRV.nonLinear(rr);
      rec.comp = HRV.composite(rec.td, rec.fd, rec.nl, rr);
    }
    state.currentRecording = rec;
    state.activeWindowId   = null;
    state.windowMode       = false;
    state.windowDraft      = null;
    this.switchView('analyze');
    UI.renderLibrary();
  },

  filterRecordings() {
    state.filters.search = document.getElementById('searchInput').value;
    UI.renderLibrary();
  },

  clearFilters() {
    state.filters.search = document.getElementById('searchInput').value = '';
    state.filters.folderId = null;
    state.filters.tags = [];
    UI.renderFolderTree(); UI.renderSidebarTags(); UI.renderLibrary();
  },

  filterByFolder(folderId) {
    state.filters.folderId = folderId || null;
    UI.renderFolderTree();
    UI.renderLibrary();
  },

  toggleTagFilter(tagId) {
    const tid = String(tagId);
    const idx = state.filters.tags.findIndex(t => String(t) === tid);
    if (idx >= 0) state.filters.tags.splice(idx, 1);
    else state.filters.tags.push(tid);
    UI.renderSidebarTags();
    UI.renderLibrary();
  },

  sortRecordings(val) {
    state.filters.sortBy = val;
    UI.renderLibrary();
  },

  setLibraryView(view) {
    state.libraryView = view;
    for (const [id, v] of [['gridViewBtn', 'grid'], ['listViewBtn', 'list']]) {
      const b = document.getElementById(id);
      b.classList.toggle('active', v === view);
      b.setAttribute('aria-pressed', String(v === view));
    }
    UI.renderLibrary();
  },

  async createFolder() {
    const name = document.getElementById('newFolderName').value.trim();
    if (!name) return;
    const folder = { id: Date.now() + '', name, created: Date.now() };
    await DB.put('folders', folder);
    document.getElementById('newFolderName').value = '';
    await this.loadFolders();
    UI.renderFolderList();
    UI.notify(`Carpeta "${name}" creada`, 'success');
  },

  async deleteFolder(id) {
    if (!confirm('¿Eliminar esta carpeta? Sus grabaciones se conservan, sin carpeta.')) return;
    // Desasigna las grabaciones que apuntaban a esta carpeta para que no
    // queden invisibles bajo un filtro que ya no existe.
    for (const r of state.recordings.filter(r => r.folderId === id)) {
      r.folderId = null;
      await DB.put('recordings', r);
    }
    await DB.del('folders', id);
    if (state.filters.folderId === id) state.filters.folderId = null;
    await this.loadFolders();
    await this.loadRecordings();
    UI.renderFolderList();
  },

  async createTag() {
    const name = document.getElementById('newTagName').value.trim();
    const color = document.getElementById('newTagColor').value;
    if (!name) return;
    const tag = { id: Date.now() + '', name, color, created: Date.now() };
    await DB.put('tags', tag);
    document.getElementById('newTagName').value = '';
    await this.loadTags();
    UI.renderTagList();
    UI.notify(`Etiqueta "${name}" creada`, 'success');
  },

  async deleteTag(id) {
    if (!confirm('¿Eliminar esta etiqueta?')) return;
    const tid = String(id);
    // Quita la etiqueta de las grabaciones y del filtro activo para que
    // nada quede apuntando a una etiqueta que ya no existe.
    for (const r of state.recordings.filter(r => (r.tagIds || []).some(t => String(t) === tid))) {
      r.tagIds = r.tagIds.filter(t => String(t) !== tid);
      await DB.put('recordings', r);
    }
    state.filters.tags = state.filters.tags.filter(t => String(t) !== tid);
    await DB.del('tags', id);
    await this.loadTags();
    await this.loadRecordings();
    UI.renderTagList();
  },

  async deleteRecording(id) {
    const name = state.recordings.find(r => r.id === id)?.name || '';
    if (!confirm(`¿Eliminar "${name}"? No se puede deshacer.`)) return;
    await DB.del('recordings', id);
    if (state.currentRecording?.id === id) state.currentRecording = null;
    await this.loadRecordings();
    UI.notify('Grabación eliminada', 'success');
  },

  toggleTheme() {
    const curr = document.documentElement.getAttribute('data-theme');
    const next = curr === 'dark' ? 'light' : 'dark';
    this.applyTheme(next);
    this.saveSetting('theme', next);
  },

  applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    state.theme = theme;
    const toggle = document.getElementById('themeToggle');
    if (toggle) toggle.setAttribute('aria-checked', String(theme === 'dark'));
    document.getElementById('themeBtn').innerHTML = ico(theme === 'dark' ? 'moon' : 'sun');
    // Re-render charts with new colors
    if (state.currentRecording) {
      requestAnimationFrame(() => {
        if (state.currentView === 'analyze') UI.renderAnalysis(state.currentRecording);
        if (state.currentView === 'clean') Clean.redraw();
      });
    }
  },

  async clearAll() {
    if (!confirm(`¿Eliminar ${plural(state.recordings.length, 'grabación', 'grabaciones')}, las carpetas y las etiquetas de este navegador? No se puede deshacer. Si quieres conservarlas, descarga antes una copia de seguridad.`)) return;
    await DB.clearStore('recordings');
    await DB.clearStore('folders');
    await DB.clearStore('tags');
    state.recordings = []; state.folders = []; state.tags = [];
    state.currentRecording = null;
    await this.loadAll();
    this.switchView('library');
    UI.notify('Todos los datos eliminados', 'success');
  },
  
  /**
   * Switch the mobile tab on the Analyze view.
   * @param {'metrics'|'charts'} tab
   */
  switchAnalyzeTab(tab) {
    state.mobileAnalyzeTab = tab;
    const view = document.getElementById('view-analyze');
    if (!view) return;

    view.classList.remove('tab-metrics', 'tab-charts');
    view.classList.add('tab-' + tab);

    document.querySelectorAll('#analyzeTabBar .mst-btn').forEach(b =>
      { b.classList.toggle('active', b.dataset.tab === tab); b.setAttribute('aria-pressed', String(b.dataset.tab === tab)); }
    );

    // Charts rendered into a hidden container have 0-size; re-render when revealed
    if (tab === 'charts' && state.currentRecording) {
      requestAnimationFrame(() => { this._redrawAnalysis(); UI._renderDynamicTab(state.dynamicTab); });
    }
  },

  /**
   * Switch the mobile tab on the Clean view.
   * @param {'tools'|'chart'} tab
   */
  switchCleanTab(tab) {
    state.mobileCleanTab = tab;
    const view = document.getElementById('view-clean');
    if (!view) return;

    view.classList.remove('tab-tools', 'tab-chart');
    view.classList.add('tab-' + tab);

    document.querySelectorAll('#cleanTabBar .mst-btn').forEach(b =>
      { b.classList.toggle('active', b.dataset.tab === tab); b.setAttribute('aria-pressed', String(b.dataset.tab === tab)); }
    );

    // Re-draw when chart tab becomes visible (canvas was hidden during init)
    if (tab === 'chart') requestAnimationFrame(() => Clean.redraw());
  },
  
  /**
   * Registro de ejemplo: 5 min de reposo, 5 de ejercicio suave y 5 de recuperación.
   * Es una serie simulada con semilla fija, con algunos latidos ectópicos para probar la limpieza.
   */
  _exampleSeries() {
    let a = 20260304;
    const rnd = () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
    const rr = [], cuts = [0, 0, 0];
    let t = 0, drift = 0;
    while (t < 900) {
      const up = 1 / (1 + Math.exp(-(t - 318) / 14)), down = 1 / (1 + Math.exp(-(t - 635) / 32));
      const ex = up * (1 - down);                              // 0 en reposo, 1 en ejercicio
      drift = 0.97 * drift + gauss() * 2.4;
      const vagal = 1 - 0.85 * ex, fr = 0.24 + 0.12 * ex;
      const v = 905 - 335 * ex + 34 * vagal * Math.sin(2 * Math.PI * fr * t) + 22 * vagal * Math.sin(2 * Math.PI * 0.095 * t + 1) +
                drift * vagal + gauss() * (3 + 9 * vagal);
      rr.push(Math.round(v)); t += v / 1000;
      if (t < 300) cuts[0] = rr.length; if (t < 600) cuts[1] = rr.length; cuts[2] = rr.length;
    }
    for (const i of [97, 236, cuts[1] + 120, cuts[1] + 251]) {   // extrasístole y pausa compensatoria
      const e = Math.round(rr[i] * 0.62); rr[i + 1] += rr[i] - e; rr[i] = e;
    }
    return { rr, cuts };
  },

  async loadExample() {
    const prev = state.recordings.find(r => r.id === 'ejemplo-simulado');
    if (prev) { this.selectRecording(prev.id); return; }
    const { rr, cuts } = this._exampleSeries(), now = Date.now();
    const rec = {
      id: 'ejemplo-simulado', name: 'Ejemplo simulado: reposo, ejercicio y recuperación',
      folderId: null, tagIds: [], created: now, modified: now,
      rawData: [...rr], rrMs: rr, cleanRR: [...rr], removedBeats: [],
      metadata: { condition: '5 min de reposo, 5 de ejercicio y 5 de recuperación', notes: 'Serie simulada por HRV Studio para probar la herramienta. No corresponde a una persona.' },
      windows: [['Reposo', 0, cuts[0] - 1], ['Ejercicio', cuts[0], cuts[1] - 1], ['Recuperación', cuts[1], cuts[2] - 1]]
        .map(([label, startBeat, endBeat], i) => ({ id: `ejemplo-${i + 1}`, label, color: WindowMgr.COLORS[i], startBeat, endBeat })),
      ...HRV.fullAnalysis(rr)
    };
    state.currentRecording = rec;
    for (const w of rec.windows) w.analysis = WindowMgr._analyze(w);
    await DB.put('recordings', rec);
    await this.loadRecordings();
    this.selectRecording(rec.id);
    UI.notify('Registro simulado con cuatro latidos ectópicos. Pruébalo en Limpiar', 'success');
  },

  closeWelcome() {
    try { localStorage.setItem('hrv_welcomed', '1'); } catch {}
    UI.closeModal('welcomeModal');
  },
  
  toggleSidebar() {
    const sb  = document.getElementById('sidebar');
    const ov  = document.getElementById('sidebarOverlay');
    const btn = document.getElementById('hamburger');
    if (!sb) return;
    const isOpen = sb.classList.contains('drawer-open');
    sb.classList.toggle('drawer-open', !isOpen);
    if (ov)  ov.classList.toggle('active', !isOpen);
    if (btn) btn.innerHTML = ico(isOpen ? 'menu' : 'x');
    if (btn) btn.setAttribute('aria-expanded', String(!isOpen));
  },

  closeSidebar() {
    const sb  = document.getElementById('sidebar');
    const ov  = document.getElementById('sidebarOverlay');
    const btn = document.getElementById('hamburger');
    if (!sb) return;
    sb.classList.remove('drawer-open');
    if (ov)  ov.classList.remove('active');
    if (btn) { btn.innerHTML = ico('menu'); btn.setAttribute('aria-expanded', 'false'); }
  },

  bindEvents() {
    // Close modals on overlay click
    document.querySelectorAll('.modal-overlay').forEach(overlay => {
      overlay.addEventListener('mousedown', e => { if (e.target === overlay) UI.dismissModal(overlay); });
    });

    // Limpieza y tacograma: mouse, lápiz y dedo con los mismos eventos
    const content = document.getElementById('content');
    content.addEventListener('click', e => { if (e.target.id === 'cleanChart') Clean.handleCleanClick(e); });
    content.addEventListener('pointerdown', e => {
      if (e.target.id === 'cleanChart') Clean.handleCleanDown(e);
      if (e.target.id === 'tachogramInteractive') this._tachoDown(e);
    });
    document.addEventListener('pointermove', e => { Clean.handleCleanMove(e); this._tachoMove(e); });
    document.addEventListener('pointerup', e => { Clean.handleCleanUp(e); this._tachoUp(e); });
    document.addEventListener('pointercancel', () => { Clean.cancelDrag(); this._tachoCancel(); });

    window.addEventListener('beforeunload', e => {
      if (state.currentView === 'clean' && Clean.dirty) e.preventDefault();
    });

    // ── Global drag-drop anywhere on the window ──────────────────────────────
    let _dragCnt = 0;
    const _ov    = document.getElementById('dropOverlay');
    window.addEventListener('dragenter', e => {
      if (![...( e.dataTransfer?.items || [])].some(i => i.kind === 'file')) return;
      if (++_dragCnt === 1 && _ov) _ov.style.display = 'flex';
    });
    window.addEventListener('dragleave', () => {
      if (--_dragCnt <= 0) { _dragCnt = 0; if (_ov) _ov.style.display = 'none'; }
    });
    window.addEventListener('dragover', e => e.preventDefault());
    window.addEventListener('drop', e => {
      e.preventDefault();
      _dragCnt = 0;
      if (_ov) _ov.style.display = 'none';
      const files = e.dataTransfer?.files;
      if (!files?.length) return;
      // Don't re-open if already inside the import drop zone (handled by IO.drop)
      if (e.target.closest?.('#importDrop')) return;
      UI.openImport();
      requestAnimationFrame(() => IO.handleFiles(files));
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', e => {
      const open = [...document.querySelectorAll('.modal-overlay.open')].pop();
      if (e.key === 'Escape') {
        if (!document.getElementById('infoTooltip').hidden) document.getElementById('infoTooltip').hidden = true;
        else if (open) UI.dismissModal(open);
        else if (state.windowMode) WindowMgr.toggleAddMode();
        else this.closeSidebar();
      }
      if (e.key === 'Tab' && open) {        // el foco no sale de la ventana abierta
        const f = [...open.querySelectorAll('button,input,select,textarea,a[href],iframe')].filter(x => !x.disabled && x.offsetParent !== null);
        const first = f[0], last = f[f.length - 1];
        if (e.shiftKey && (document.activeElement === first || !open.contains(document.activeElement) || document.activeElement.classList.contains('modal'))) { e.preventDefault(); last?.focus(); }
        else if (!e.shiftKey && (document.activeElement === last || !open.contains(document.activeElement))) { e.preventDefault(); first?.focus(); }
      }
      // Los elementos con role="button" responden al teclado como un botón
      if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[role="button"]')) { e.preventDefault(); e.target.click(); }
    });

    // Window resize - redraw charts
    let resizeTimer;
    window.addEventListener('resize', () => {
      // Auto-close drawer when resizing to desktop width
      if (window.innerWidth > 768) this.closeSidebar();

      // Remove tab classes when switching to desktop (harmless but tidy)
      if (window.innerWidth > 768) {
        document.getElementById('view-analyze')?.classList.remove('tab-metrics', 'tab-charts');
        document.getElementById('view-clean')?.classList.remove('tab-tools', 'tab-chart');
      }

      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (state.currentView === 'clean') Clean.redraw();
        if (state.currentView === 'analyze' && state.currentRecording) {
          this._redrawAnalysis();
        }
      }, 200);
    });
    
    // ── Info tooltip handler ──
    const tip = document.getElementById('infoTooltip');
    const show = icon => {
      const m = METRIC_INFO[icon.dataset.metric], c = CLEAN_INFO[icon.dataset.clean], info = m || c;
      if (!info) return;
      const line = (label, text) => `<p><b>${label}</b> ${text}</p>`;
      tip.innerHTML = `<strong>${info.n}</strong><p>${info.d}</p>` + (m
        ? line('Cálculo:', m.c) + line('Referencia:', m.r) + line('Cómo leerla:', m.a)
        : line('Referencia:', c.r) + line('A favor:', c.pros) + line('En contra:', c.cons));
      tip.hidden = false;
      const rc = icon.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
      tip.style.left = Math.max(10, Math.min(rc.left + rc.width / 2 - w / 2, window.innerWidth - w - 10)) + 'px';
      tip.style.top = (rc.top - h - 8 < 10 ? Math.min(rc.bottom + 8, Math.max(10, window.innerHeight - h - 10)) : rc.top - h - 8) + 'px';
      document.querySelectorAll('[aria-describedby="infoTooltip"]').forEach(x => x.removeAttribute('aria-describedby'));
      icon.setAttribute('aria-describedby', 'infoTooltip');
    };
    const near = e => e.target.closest?.('.mi-info');
    document.addEventListener('mouseover', e => { if (near(e)) show(near(e)); });
    document.addEventListener('mouseout', e => { if (near(e) && document.activeElement !== near(e)) tip.hidden = true; });
    document.addEventListener('focusin', e => { near(e) ? show(near(e)) : (tip.hidden = true); });
    document.addEventListener('click', e => { near(e) ? show(near(e)) : (tip.hidden = true); });
    document.addEventListener('scroll', () => { tip.hidden = true; }, true);
  },

  /** Vuelve a dibujar los gráficos de análisis: el registro completo o la ventana activa. */
  _redrawAnalysis() {
    const rec = state.currentRecording, rr = rec?.cleanRR || rec?.rrMs;
    if (!rr) return;
    const w = WindowMgr.getActive(), part = w ? rr.slice(w.startBeat, w.endBeat + 1) : rr;
    Charts.renderInteractiveTachogram(rr, WindowMgr.getAll(), null);
    Charts.renderHistogram(part);
    Charts.renderDiffHist(part);
    Charts.renderPSD(null, part);
    Charts.renderPoincare(part, w?.analysis?.td || rec.td);
  },

  // Dibujo de una ventana sobre el tacograma
  _tachoBeat(e) {
    const c = document.getElementById('tachogramInteractive');
    return c?._p ? c._p.toBeat(e.clientX - c.getBoundingClientRect().left) : null;
  },
  _tachoDraw() {
    const rr = state.currentRecording?.cleanRR || state.currentRecording?.rrMs;
    if (rr) Charts.renderInteractiveTachogram(rr, WindowMgr.getAll(), state.windowDraft);
  },
  _tachoDown(e) {
    const b = this._tachoBeat(e);
    if (b === null) return;
    if (state.windowMode) { state.windowDraft = { startBeat: b, endBeat: b }; e.preventDefault(); return; }
    const w = WindowMgr.getAll().find(x => b >= x.startBeat && b <= x.endBeat);   // tocar una ventana la abre
    if (w && w.id !== state.activeWindowId) WindowMgr.setActive(w.id);
  },
  _tachoMove(e) {
    if (!state.windowDraft) return;
    state.windowDraft.endBeat = this._tachoBeat(e) ?? state.windowDraft.endBeat;
    this._tachoDraw();
  },
  _tachoUp() {
    if (!state.windowDraft) return;
    const { startBeat, endBeat } = state.windowDraft;
    state.windowDraft = null;
    if (startBeat === endBeat) { this._tachoDraw(); return; }
    const win = WindowMgr.create(startBeat, endBeat);
    win ? WindowMgr.finish(win) : this._tachoDraw();
  },
  _tachoCancel() { if (state.windowDraft) { state.windowDraft = null; this._tachoDraw(); } }
};

// ===== BOOT =====
window.addEventListener('DOMContentLoaded', () => App.init());
