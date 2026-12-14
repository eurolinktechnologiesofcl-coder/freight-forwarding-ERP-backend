// Vector Form XObject extracted from files/Apex global logo.pdf
// ArtBox: [205.115, 165.297, 636.775, 409.001]
const LOGO_CONTENT_B64 =
  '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';

const LOGO_FONT_B64 =
  'SIkckG1IU1EYx8/ZdM42rxneHF69u4Lp3nNmvmQSvuSKgRSKhUzdpssEaTKdohKRnzLH3IdIIbOBBKEiQlEfLCjoRSLSQnDS176kafQhnnt5FnTW84fnz3nOA7/zP5SkqQilNNftqu+40GZtDIaHw6GAvSE40JuaF8oClXPT5AI9P3miIF1Q3qZDXjaU5MwrOceIitLyc43BwbFQf9/1YcnUY5bKy5zlkn9M6vH7/H6HVD8wIP2/HJJCgaFAaCTQ6zjZ3No2NhiQyqTewDXCqpiYiIXYSRmpIKeJlj2IqEgn+Uy+U0Lb6Qu6wz2bAot8Fix0CSxqpRNaefeTqRnXqtbVd95bK2CmbQ8yQbu3D5mJTV/LqnFzJRbdWNYCbUHtDhYK6MFKrMYO9EAlVoIHiuDILmRsGLn3t8AhN4Gd3ge7Wrkp5/CYjUWREgENGXfvTS+IT7cjy8IDjetGbQ8j6a17kAX6/X3Qf9v0u9eMX1Zj0Y+MpHZjVgJFAbvxDFM3eoE5dIMRjiZSpLX1GTDE87mkOT6idI3SLXCqt46DU+lCp4aTYmCQE6P0DTjU8tcYD4akSk6g468ng9udBKt8Eaz0IfNmtqBMQZIHH9ZCTQqENUw+BmQOXoZkc/CKSQ0EedD9LEUd6iymVDcdgg50h79AZ+SujgMnR4Cj62CDx2BTL8JtHpuguA4q4MrvA8hjX3VqpX1ORNfz/tnX+R/exV+93L5TvSCCLZzOYIWf0Iw8is1YKuIjue4AbfkNVRNtl6vmfkyInCc+Iu+CgUKUJYUoi8qOYRbsD+bBqIYbn1e6ZmanNRE9B0u5yiX+nwADALMkLAE=';

export const APEX_LOGO_BBOX = {
  minX: 205.115,
  minY: 165.297,
  width: 636.775 - 205.115,
  height: 409.001 - 165.297,
} as const;

export function buildApexLogoPdfObjects(startObjId: number): {
  formObjId: number;
  objects: Buffer[];
} {
  const formId = startObjId;
  const fontId = startObjId + 1;
  const gsId = startObjId + 2;
  const fontFileId = startObjId + 3;
  const fontDescId = startObjId + 4;
  const mcId = startObjId + 5;
  const fn1Id = startObjId + 6;
  const fn2Id = startObjId + 7;
  const sh0Id = startObjId + 8;
  const fn3Id = startObjId + 9;
  const fn4Id = startObjId + 10;
  const sh1Id = startObjId + 11;

  const logoStream = Buffer.from(LOGO_CONTENT_B64, 'base64');
  const fontStream = Buffer.from(LOGO_FONT_B64, 'base64');

  const wrapStreamObj = (id: number, dict: string, data: Buffer): Buffer =>
    Buffer.concat([
      Buffer.from(`${id} 0 obj\n${dict}\nstream\n`, 'utf8'),
      data,
      Buffer.from('\nendstream\nendobj\n', 'utf8'),
    ]);

  const objects: Buffer[] = [
    wrapStreamObj(
      formId,
      `<< /Type /XObject /Subtype /Form /FormType 1 /BBox [205.115 165.297 636.775 409.001] /Resources << /ExtGState << /GS0 ${gsId} 0 R >> /Font << /T1_0 ${fontId} 0 R >> /ProcSet [/PDF /Text] /Properties << /MC0 ${mcId} 0 R >> /Shading << /Sh0 ${sh0Id} 0 R /Sh1 ${sh1Id} 0 R >> >> /Filter /FlateDecode /Length ${logoStream.length} >>`,
      logoStream,
    ),
    Buffer.from(
      `${fontId} 0 obj\n<< /BaseFont /KGAZHT+Couture-Bold /Encoding /WinAnsiEncoding /FirstChar 67 /FontDescriptor ${fontDescId} 0 R /LastChar 84 /Subtype /Type1 /Type /Font /Widths [741 0 0 0 759 0 295 0 0 593 0 0 778 0 0 0 649 653] >>\nendobj\n`,
      'utf8',
    ),
    Buffer.from(
      `${gsId} 0 obj\n<< /AIS false /BM /Normal /CA 1.0 /OP false /OPM 1 /SA true /SMask /None /Type /ExtGState /ca 1.0 /op false >>\nendobj\n`,
      'utf8',
    ),
    wrapStreamObj(
      fontFileId,
      `<< /Filter /FlateDecode /Length ${fontStream.length} /Subtype /Type1C >>`,
      fontStream,
    ),
    Buffer.from(
      `${fontDescId} 0 obj\n<< /Ascent 816 /CapHeight 714 /CharSet (/C/G/I/L/O/S/T) /Descent -102 /Flags 65568 /FontBBox [-9 -102 1307 816] /FontFamily (Couture) /FontFile3 ${fontFileId} 0 R /FontName /KGAZHT+Couture-Bold /FontStretch /Normal /FontWeight 700 /ItalicAngle 0 /StemV 156 /Type /FontDescriptor /XHeight 714 >>\nendobj\n`,
      'utf8',
    ),
    Buffer.from(
      `${mcId} 0 obj\n<< /Color [20224 32768 65535] /Dimmed false /Editable true /Preview true /Printed true /Title (Layer 1) /Visible true >>\nendobj\n`,
      'utf8',
    ),
    Buffer.from(
      `${fn1Id} 0 obj\n<< /C0 [0.0666667 0.690196 0.854902] /C1 [0.0 0.427451 0.654902] /Domain [0.0 1.0] /FunctionType 2 /N 1.0 >>\nendobj\n`,
      'utf8',
    ),
    Buffer.from(
      `${fn2Id} 0 obj\n<< /Bounds [] /Domain [0.0 1.0] /Encode [0.0 1.0] /FunctionType 3 /Functions [${fn1Id} 0 R] >>\nendobj\n`,
      'utf8',
    ),
    Buffer.from(
      `${sh0Id} 0 obj\n<< /AntiAlias false /ColorSpace /DeviceRGB /Coords [0.0 0.0 1.0 0.0] /Domain [0.0 1.0] /Extend [true true] /Function ${fn2Id} 0 R /ShadingType 2 >>\nendobj\n`,
      'utf8',
    ),
    Buffer.from(
      `${fn3Id} 0 obj\n<< /C0 [0.0666667 0.690196 0.854902] /C1 [0.0 0.427451 0.654902] /Domain [0.0 1.0] /FunctionType 2 /N 1.88967 >>\nendobj\n`,
      'utf8',
    ),
    Buffer.from(
      `${fn4Id} 0 obj\n<< /Bounds [] /Domain [0.0 1.0] /Encode [0.0 1.0] /FunctionType 3 /Functions [${fn3Id} 0 R] >>\nendobj\n`,
      'utf8',
    ),
    Buffer.from(
      `${sh1Id} 0 obj\n<< /AntiAlias false /ColorSpace /DeviceRGB /Coords [0.0 0.0 1.0 0.0] /Domain [0.0 1.0] /Extend [true true] /Function ${fn4Id} 0 R /ShadingType 2 >>\nendobj\n`,
      'utf8',
    ),
  ];

  return { formObjId: formId, objects };
}
