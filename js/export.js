// export.js: turn ride samples into a CSV file and download it.
// Open the CSV in pandas or a notebook to fit your own power curve, compare rides, etc.

const COLUMNS = ['t_s', 'wheel_kmh', 'wheel_km', 'power_w', 'road_kmh', 'road_km', 'grade_pct', 'ele_m'];

export function samplesToCsv(samples) {
  const rows = samples.map((s) => COLUMNS.map((c) => s[c]).join(','));
  return [COLUMNS.join(','), ...rows].join('\n');
}

export function downloadCsv(filename, csvText) {
  const blob = new Blob([csvText], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
