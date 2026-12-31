// Only exact aliases are equivalent for routing. Never infer a jurisdiction
// from an address fragment or silently map an unknown name to the district HQ.
export const talukaAliases: [string, string[]][] = [
  ['Nanded', ['nanded', 'नांदेड', 'नांदेड़']],
  ['Ardhapur', ['ardhapur', 'अर्धापूर', 'अर्धापुर']],
  ['Mudkhed', ['mudkhed', 'मुदखेड', 'मुदखेड़']],
  ['Bhokar', ['bhokar', 'भोकर']],
  ['Biloli', ['biloli', 'बिलोली', 'बेलौली', 'बिलौली']],
  ['Degloor', ['degloor', 'deglur', 'देगलूर', 'देगलुर']],
  ['Kandhar', ['kandhar', 'कंधार']],
  ['Loha', ['loha', 'लोहा']],
  ['Naigaon', ['naigaon', 'नायगाव', 'नायगांव']],
  ['Hadgaon', ['hadgaon', 'हदगाव', 'हदगांव']],
  ['Kinwat', ['kinwat', 'किनवट']],
  ['Mahur', ['mahur', 'माहूर', 'माहुर']],
  ['Dharmabad', ['dharmabad', 'धर्माबाद']],
  ['Umri', ['umri', 'उमरी']],
  ['Himayatnagar', ['himayatnagar', 'हिमायतनगर']],
  ['Mukhed', ['mukhed', 'मुखेड', 'मुखेड़']],
];

const aliases = new Map(talukaAliases.flatMap(([name, values]) =>
  values.map(value => [value.normalize('NFC'), name] as const)));

export function isMissingLocationValue(value?: string | null) {
  const place = value?.trim();
  return !place || /^(?:unknown|unspecified|withheld|general|none|n\/a|null)(?: locality| taluka)?$/i.test(place);
}

export function canonicalTaluka(value: string) {
  const name = value.trim().normalize('NFC');
  return aliases.get(name.toLowerCase()) ?? name;
}
