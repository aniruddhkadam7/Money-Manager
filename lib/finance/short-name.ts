/** Long bank names as people say them, for tight rows: "Kotak Mahindra Bank" -> "Kotak". */
const SHORT: [RegExp, string][] = [
  [/^kotak\s+mahindra(\s+bank)?(?=\s|$)/i, "Kotak"],
  [/^state\s+bank\s+of\s+india(?=\s|$)/i, "SBI"],
  [/^punjab\s+national\s+bank(?=\s|$)/i, "PNB"],
  [/^bank\s+of\s+baroda(?=\s|$)/i, "BoB"],
  [/^(hdfc|icici|axis|idfc\s+first|yes|indusind|federal|canara|union|au\s+small\s+finance)\s+bank(?=\s|$)/i, "$1"],
];

/** An account's name, shortened only where a bank's full name makes it long ("Kotak Mahindra Bank" -> "Kotak"). */
export function shortAccountName(name: string): string {
  for (const [re, to] of SHORT) if (re.test(name)) return name.replace(re, to).replace(/\s+/g, " ").trim();
  return name;
}
