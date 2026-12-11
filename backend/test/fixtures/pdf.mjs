export function testPdf(pages) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count " + pages.length + " /Kids [" +
      pages.map((_, i) => (4 + i * 2) + " 0 R").join(" ") + "] >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (const [i, lines] of pages.entries()) {
    const stream = lines === null
      ? "q 120 0 0 120 24 600 cm BI /W 1 /H 1 /CS /G /BPC 8 ID\n*\nEI Q"
      : lines.map((text, line) => "BT /F1 12 Tf 70 " + (720 - 20 * line) +
        " Td (" + text + ") Tj ET").join("\n");
    objects.push(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents " +
        (5 + i * 2) + " 0 R >>",
      "<< /Length " + Buffer.byteLength(stream) + " >>\nstream\n" + stream + "\nendstream",
    );
  }
  let raw = "%PDF-1.4\n";
  const addresses = ["0000000000 65535 f \n"];
  for (const [i, object] of objects.entries()) {
    addresses.push(String(Buffer.byteLength(raw)).padStart(10, "0") + " 00000 n \n");
    raw += (i + 1) + " 0 obj\n" + object + "\nendobj\n";
  }
  const start = Buffer.byteLength(raw);
  raw += "xref\n0 " + addresses.length + "\n" + addresses.join("") +
    "trailer\n<< /Size " + addresses.length + " /Root 1 0 R >>\nstartxref\n" + start + "\n%%EOF\n";
  return Buffer.from(raw);
}
