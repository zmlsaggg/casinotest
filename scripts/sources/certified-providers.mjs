/**
 * Curated, sourced records for operators whose regulator publishes only an
 * interactive portal or a PDF licence certificate. Every value must be
 * verifiable on the linked primary source; entries are reviewed manually.
 * This fills the gaps that bulk registers cannot cover (notably Curaçao).
 */
export const CURATED_LICENCES = [
  {
    id: "CGA:OGL/2024/1451/0918",
    regulator: "CGA",
    regulatorName: "Curaçao Gaming Authority",
    jurisdiction: "CW",
    licensee: "Medium Rare N.V.",
    tradingNames: ["Stake"],
    licenceNumber: "OGL/2024/1451/0918",
    licenceType: "B2C",
    activities: ["Online casino", "Sportsbook"],
    status: "conditional",
    statusDetail:
      "The CGA licence certificate for stake.com shows the licence as Active, while the CGA publicly distributed OGL registry (11 December 2026) lists the same licence as “Assessment in progress” with a stated expiry of 9 June 2026.",
    issued: "2025-06-09",
    expires: "2026-06-09",
    domains: ["stake.com"],
    sourceUrl: "https://cga.cw/register/verify/OGL/2024/1451/0918",
    checkedAt: "2026-12-11"
  }
];

export const CERTIFICATE_HOLDERS = [
  { name: "eCOGRA Limited", type: "Test lab", source: "https://gamingcontrol.spin-cdn.com/media/license_registry/20260831_20260831_list_of_certificates_holder_acc_art_517_lok.pdf" },
  { name: "Gaming Laboratories International LLC GLI", type: "Test lab", source: "https://gamingcontrol.spin-cdn.com/media/license_registry/20260831_20260831_list_of_certificates_holder_acc_art_517_lok.pdf" },
  { name: "BMM Spain Testlabs S.L.U.", type: "Test lab", source: "https://gamingcontrol.spin-cdn.com/media/license_registry/20260831_20260831_list_of_certificates_holder_acc_art_517_lok.pdf" },
  { name: "Gaming Associates Europe LTD", type: "Test lab", source: "https://gamingcontrol.spin-cdn.com/media/license_registry/20260831_20260831_list_of_certificates_holder_acc_art_517_lok.pdf" },
  { name: "Quinel Limited", type: "Test lab", source: "https://gamingcontrol.spin-cdn.com/media/license_registry/20260831_20260831_list_of_certificates_holder_acc_art_517_lok.pdf" },
  { name: "Cadre BV", type: "Alternative dispute resolution", source: "https://gamingcontrol.spin-cdn.com/media/license_registry/20260831_20260831_list_of_certificates_holder_acc_art_517_lok.pdf" },
  { name: "eCOGRA", type: "Alternative dispute resolution", source: "https://gamingcontrol.spin-cdn.com/media/license_registry/20260831_20260831_list_of_certificates_holder_acc_art_517_lok.pdf" },
  { name: "IBAS", type: "Alternative dispute resolution", source: "https://gamingcontrol.spin-cdn.com/media/license_registry/20260831_20260831_list_of_certificates_holder_acc_art_517_lok.pdf" }
];
