# HRV Studio

Análisis de variabilidad de la frecuencia cardíaca (HRV) en el navegador: https://matcasti.github.io/HRV-Studio/

Importas los intervalos RR de una grabación, los limpias, comparas ventanas (por ejemplo reposo, ejercicio y recuperación) y descargas un reporte o los datos.

## Para empezar

Abre la página y elige **Usar el registro de ejemplo**. Es una serie simulada de 15 minutos con tres ventanas y cuatro latidos ectópicos para probar la limpieza.

Para tus datos sirve un `.txt`, `.csv` o `.tsv` con un intervalo RR por fila, en milisegundos o en segundos. Si el archivo tiene varias columnas, eliges cuál usar antes de importar.

## Qué calcula

- **Tiempo:** media RR, SDNN, RMSSD, pNN50, pNN20, CV, índice triangular, SDANN e índice SDNN.
- **Frecuencia:** VLF, LF, HF, unidades normalizadas, LF/HF y frecuencias pico, con bandas ajustables.
- **No lineales:** SD1, SD2, SampEn, ApEn, DFA α1 y α2, dimensión de correlación.
- **Compuestos:** CVI, CSI, índice de tensión de Baevsky y capacidades de aceleración y desaceleración (PRSA).

Cada métrica tiene en la aplicación una ayuda con su cálculo, su referencia y sus límites. Los valores de referencia son orientativos: dependen de la edad, la postura, la respiración y la duración del registro.

HRV Studio es una herramienta de investigación y docencia. No es un dispositivo médico ni entrega diagnósticos.

## Tus datos

Las grabaciones se guardan solo en tu navegador (IndexedDB) y no se envían a ningún servidor. Si borras los datos del navegador, las pierdes: descarga una copia de seguridad cada cierto tiempo desde **Exportar**.

La página carga las fuentes desde Google Fonts y la biblioteca de gráficos desde cdnjs.

## Código

Es un sitio estático, sin compilación: `index.html`, `css/style.css` y `js/app.js`. Para usarlo en tu computador basta con servir la carpeta, por ejemplo con `python3 -m http.server`.

Las pruebas:

```
npm install --no-save jsdom fake-indexeddb
node tests/app.test.mjs
```

## Autor

Matías Castillo-Aguilar, [matcasti.github.io/matcasti](https://matcasti.github.io/matcasti/).
