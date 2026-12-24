/** What a good line tends to show in each field. Short on purpose: these steer, they don't add facts. */
export const FIELD_NOTES: Record<string, string> = {
  software: 'Field: software. Readers look for what was built, with what, and for whom or at what scale. A project people used beats a list of tools.',
  data: 'Field: data and machine learning. Readers look for the question, the size of the data, the method, and how it was judged.',
  electrical: 'Field: electrical and computer engineering. Readers look for the part they owned (schematic, layout, firmware, bring-up), the constraint, and how it was tested.',
  mechanical: 'Field: mechanical engineering. Readers look for the part or rig, the method (CAD, FEA, machining), the load, tolerance or material, and whether it was made and tested.',
  aerospace: 'Field: aerospace. Readers look for the subsystem, the requirement or standard, the analysis, and the test that backed it.',
  finance: 'Field: finance. Readers look for what was modeled or analyzed, the size, the sources, and what decision it fed.',
  general: '',
};
