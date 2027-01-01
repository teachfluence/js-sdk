export interface ClaimRefusal {
  shadowReport: { count: number; sampleUrls: string[] } | null;
  userErrors?: { message: string }[] | null;
}

export function formatClaimRefusal(
  refusal: ClaimRefusal,
  route: string,
): string[] {
  const messages =
    refusal.userErrors?.map((error) => error.message).join('; ') ?? '';

  if (!refusal.shadowReport) {
    return [messages || 'The route claim was refused.', ...waysPastLiveWork(messages)];
  }

  const { count, sampleUrls } = refusal.shadowReport;

  const head =
    count > 0
      ? [
          `\nRoute "${route}" would shadow ${count} existing page(s):`,
          ...sampleUrls.map((url) => `  ${url}`),
        ]
      : [`\n${messages || 'This claim needs confirming.'}`];

  return [...head, '\nRe-run with --force to publish it anyway.'];
}

function waysPastLiveWork(message: string): string[] {
  const versions = /overwriteVersions: \[([\d, ]+)\]/.exec(message)?.[1].replaceAll(' ', '');

  if (!versions) return [];

  const [first] = versions.split(',');

  return [
    '\nFrom here you can:',
    `  teachfluence site pull ${first} --org <slug>    bring that version into a branch of this repository`,
    '  teachfluence site merge <this version> --org <slug>    combine both in a new draft, without git',
    `  the same deploy with --overwrite ${versions}    remove that work from the site`,
  ];
}
