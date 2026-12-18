"""Generated static pages for native PDF preview tests. No external sources."""


def sample_pdf():
    cover = (b'0.05 0.2 0.4 rg 28 38 280 155 re f\n'
             b'BT /F1 22 Tf 1 1 1 rg 47 142 Td (Agent OS PDF preview) Tj ET\n'
             b'BT /F1 11 Tf 1 1 1 rg 47 109 Td (Local static sample - first page only) Tj ET\n')
    second = (b'0.3 0.6 0.2 rg 20 20 120 120 re f\n'
              b'BT /F1 17 Tf 1 1 1 rg 35 108 Td (Second page) Tj ET\n')

    def stream(data):
        return f'<< /Length {len(data)} >>\nstream\n'.encode() + data + b'endstream'

    objects = [b'<< /Type /Catalog /Pages 2 0 R >>', b'<< /Type /Pages /Count 2 /Kids [3 0 R 6 0 R] >>',
               b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 338 232] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
               b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', stream(cover),
               b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 180 180] /Resources << /Font << /F1 4 0 R >> >> /Contents 7 0 R >>', stream(second)]
    pdf = bytearray(b'%PDF-1.4\n')
    offsets = []
    for number, obj in enumerate(objects, 1):
        offsets.append(len(pdf))
        pdf.extend(f'{number} 0 obj\n'.encode() + obj + b'\nendobj\n')
    xref = len(pdf)
    pdf.extend(f'xref\n0 {len(objects) + 1}\n0000000000 65535 f \n'.encode())
    for offset in offsets:
        pdf.extend(f'{offset:010} 00000 n \n'.encode())
    pdf.extend(f'trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n'.encode())
    return bytes(pdf)
