// The bundled sample requirements (DESIGN.md D16, §10.4). They ship in the code bundle because Forge storage is per
// installation and a judge's site starts empty. Each extraction is a real model output that passed the validator; the
// run's output is kept in fixtures/samples/ and samples.test.ts checks the two are identical.
// To add a sample: add its text, a fixture from a real run, and one entry to SAMPLES.
import type { SourceText } from "../core/index";
import type { StoredExtraction } from "../store/session";
import { hashSources, issueText } from "./sources";

export type Sample = {
  id: string;
  /** Button label. */
  title: string;
  /** The created issue's summary, exactly. */
  summary: string;
  /** The created issue's description as plain text; write it to Jira with `descriptionAdf`. */
  description: string;
  extraction: StoredExtraction;
};

const REFUND_TEXT =
  "Customers can request a refund within 30 days of purchase. Premium customers receive an additional 15 days. Discounted purchases are excluded.";

// fixtures/samples/refund.extraction.json (claude-sonnet-5-5, T-01 run sonnet-r1, valid after one retry).
const REFUND_EXTRACTION: StoredExtraction = {
  "interpretations": [
    {
      "basis": [
        {
          "kind": "issue",
          "quote": "Discounted purchases are excluded."
        },
        {
          "kind": "issue",
          "quote": "Premium customers receive an additional 15 days."
        }
      ],
      "id": "A",
      "otherwise": "reject",
      "rules": [
        {
          "then": "reject",
          "when": {
            "input": "is_discounted",
            "op": "eq",
            "value": true
          }
        },
        {
          "then": "approve",
          "when": {
            "all": [
              {
                "input": "is_premium",
                "op": "eq",
                "value": true
              },
              {
                "input": "days_since_purchase",
                "op": "le",
                "value": 45
              }
            ]
          }
        },
        {
          "then": "approve",
          "when": {
            "input": "days_since_purchase",
            "op": "le",
            "value": 30
          }
        }
      ],
      "summary": "Discounted purchases are never refundable. Otherwise the standard window is 30 days inclusive and premium is 45 days inclusive.",
      "title": "Discounted always excluded; premium gets 45 days"
    },
    {
      "basis": [
        {
          "kind": "issue",
          "quote": "Customers can request a refund within 30 days of purchase."
        },
        {
          "kind": "assumption",
          "text": "Within N days excludes day N itself."
        }
      ],
      "id": "B",
      "otherwise": "reject",
      "rules": [
        {
          "then": "reject",
          "when": {
            "input": "is_discounted",
            "op": "eq",
            "value": true
          }
        },
        {
          "then": "approve",
          "when": {
            "all": [
              {
                "input": "is_premium",
                "op": "eq",
                "value": true
              },
              {
                "input": "days_since_purchase",
                "op": "lt",
                "value": 45
              }
            ]
          }
        },
        {
          "then": "approve",
          "when": {
            "input": "days_since_purchase",
            "op": "lt",
            "value": 30
          }
        }
      ],
      "summary": "Discounted purchases are excluded. The window is exclusive: under 30 days for standard, under 45 for premium.",
      "title": "Day 30 and day 45 are outside the window"
    },
    {
      "basis": [
        {
          "kind": "issue",
          "quote": "Premium customers receive an additional 15 days."
        },
        {
          "kind": "assumption",
          "text": "Premium benefits override the discounted exclusion."
        }
      ],
      "id": "C",
      "otherwise": "reject",
      "rules": [
        {
          "then": "approve",
          "when": {
            "all": [
              {
                "input": "is_premium",
                "op": "eq",
                "value": true
              },
              {
                "input": "days_since_purchase",
                "op": "le",
                "value": 45
              }
            ]
          }
        },
        {
          "then": "reject",
          "when": {
            "input": "is_discounted",
            "op": "eq",
            "value": true
          }
        },
        {
          "then": "approve",
          "when": {
            "input": "days_since_purchase",
            "op": "le",
            "value": 30
          }
        }
      ],
      "summary": "The discount exclusion applies only to standard customers. Premium customers get 45 days even for discounted purchases.",
      "title": "Premium customers can refund discounted purchases"
    },
    {
      "basis": [
        {
          "kind": "issue",
          "quote": "Discounted purchases are excluded."
        },
        {
          "kind": "assumption",
          "text": "The exclusion only removes the premium extension, not the base window."
        }
      ],
      "id": "D",
      "otherwise": "reject",
      "rules": [
        {
          "then": "approve",
          "when": {
            "input": "days_since_purchase",
            "op": "le",
            "value": 30
          }
        },
        {
          "then": "approve",
          "when": {
            "all": [
              {
                "input": "is_premium",
                "op": "eq",
                "value": true
              },
              {
                "input": "is_discounted",
                "op": "eq",
                "value": false
              },
              {
                "input": "days_since_purchase",
                "op": "le",
                "value": 45
              }
            ]
          }
        }
      ],
      "summary": "Discounted purchases still get the standard 30 days, but the extra 15 premium days do not apply to them.",
      "title": "Discounted excluded from premium extension only"
    }
  ],
  "supported": true,
  "vocabulary": {
    "inputs": [
      {
        "boundaries": [
          30,
          45
        ],
        "kind": "int",
        "label": "Days since purchase",
        "max": 50,
        "min": 0,
        "name": "days_since_purchase"
      },
      {
        "kind": "bool",
        "label": "Premium customer",
        "name": "is_premium"
      },
      {
        "kind": "bool",
        "label": "Discounted purchase",
        "name": "is_discounted"
      }
    ],
    "outcomes": [
      "approve",
      "reject"
    ]
  },
  "model": "claude-sonnet-5-5",
  "at": "2026-12-20T08:53:36.875Z"
};

const SHIPPING_TEXT =
  "Orders of $50 or more ship free. Loyalty members get free shipping on every order. Oversized items are excluded from free shipping.";

// fixtures/samples/shipping.extraction.json (claude-sonnet-5-5, T-11 run t11-shipping-r1, valid on the first try).
const SHIPPING_EXTRACTION: StoredExtraction = {
  "interpretations": [
    {
      "basis": [
        {
          "kind": "issue",
          "quote": "Oversized items are excluded from free shipping."
        },
        {
          "kind": "assumption",
          "text": "The exclusion applies to the whole order and overrides both the $50 rule and the loyalty rule."
        }
      ],
      "id": "A",
      "otherwise": "paid_shipping",
      "rules": [
        {
          "then": "paid_shipping",
          "when": {
            "input": "has_oversized_item",
            "op": "eq",
            "value": true
          }
        },
        {
          "then": "free_shipping",
          "when": {
            "input": "loyalty_member",
            "op": "eq",
            "value": true
          }
        },
        {
          "then": "free_shipping",
          "when": {
            "input": "order_total",
            "op": "ge",
            "value": 50
          }
        }
      ],
      "summary": "Any order with an oversized item pays for shipping, even for loyalty members or orders of $50 or more.",
      "title": "Oversized exclusion beats everything"
    },
    {
      "basis": [
        {
          "kind": "issue",
          "quote": "Loyalty members get free shipping on every order."
        },
        {
          "kind": "assumption",
          "text": "'Every order' means loyalty members are free even with oversized items; the exclusion only limits the $50 rule."
        }
      ],
      "id": "B",
      "otherwise": "paid_shipping",
      "rules": [
        {
          "then": "free_shipping",
          "when": {
            "input": "loyalty_member",
            "op": "eq",
            "value": true
          }
        },
        {
          "then": "paid_shipping",
          "when": {
            "input": "has_oversized_item",
            "op": "eq",
            "value": true
          }
        },
        {
          "then": "free_shipping",
          "when": {
            "input": "order_total",
            "op": "ge",
            "value": 50
          }
        }
      ],
      "summary": "Loyalty members always ship free. For non-members, oversized items exclude the order from free shipping even above $50.",
      "title": "Loyalty 'every order' beats oversized exclusion"
    }
  ],
  "supported": true,
  "vocabulary": {
    "inputs": [
      {
        "boundaries": [
          50
        ],
        "kind": "int",
        "label": "Order total ($)",
        "max": 100,
        "min": 0,
        "name": "order_total"
      },
      {
        "kind": "bool",
        "label": "Customer is a loyalty member",
        "name": "loyalty_member"
      },
      {
        "kind": "bool",
        "label": "Order contains an oversized item",
        "name": "has_oversized_item"
      }
    ],
    "outcomes": [
      "free_shipping",
      "paid_shipping"
    ]
  },
  "model": "claude-sonnet-5-5",
  "at": "2026-12-20T09:16:37.865Z"
};

const LOCKOUT_TEXT =
  "Lock an account after 5 failed login attempts within 15 minutes. Admin accounts are exempt. Locked accounts unlock automatically after 30 minutes.";

// fixtures/samples/lockout.extraction.json (claude-sonnet-5-5, T-11 run t11-lockout-r1, valid on the first try).
const LOCKOUT_EXTRACTION: StoredExtraction = {
  "interpretations": [
    {
      "basis": [
        {
          "kind": "issue",
          "quote": "Lock an account after 5 failed login attempts within 15 minutes."
        },
        {
          "kind": "assumption",
          "text": "\"Within 15 minutes\" includes exactly 15 minutes, and the lock happens as the 5th failure occurs."
        }
      ],
      "id": "A",
      "otherwise": "no lock",
      "rules": [
        {
          "then": "no lock",
          "when": {
            "input": "is_admin",
            "op": "eq",
            "value": true
          }
        },
        {
          "then": "lock",
          "when": {
            "all": [
              {
                "input": "failed_attempts",
                "op": "ge",
                "value": 5
              },
              {
                "input": "window_minutes",
                "op": "le",
                "value": 15
              }
            ]
          }
        }
      ],
      "summary": "Five failures spanning up to and including 15 minutes lock a non-admin account.",
      "title": "Lock on 5th failure, 15 minutes inclusive"
    },
    {
      "basis": [
        {
          "kind": "issue",
          "quote": "within 15 minutes"
        },
        {
          "kind": "assumption",
          "text": "The 15-minute limit is not reached; a span of exactly 15 minutes falls outside the window."
        }
      ],
      "id": "B",
      "otherwise": "no lock",
      "rules": [
        {
          "then": "no lock",
          "when": {
            "input": "is_admin",
            "op": "eq",
            "value": true
          }
        },
        {
          "then": "lock",
          "when": {
            "all": [
              {
                "input": "failed_attempts",
                "op": "ge",
                "value": 5
              },
              {
                "input": "window_minutes",
                "op": "lt",
                "value": 15
              }
            ]
          }
        }
      ],
      "summary": "Five failures must happen in strictly less than 15 minutes; a span of exactly 15 minutes does not lock.",
      "title": "15 minutes is exclusive"
    },
    {
      "basis": [
        {
          "kind": "issue",
          "quote": "Lock an account after 5 failed login attempts"
        },
        {
          "kind": "assumption",
          "text": "\"After 5 failed attempts\" means after the 5th has already passed, so a 6th failure triggers the lock."
        }
      ],
      "id": "C",
      "otherwise": "no lock",
      "rules": [
        {
          "then": "no lock",
          "when": {
            "input": "is_admin",
            "op": "eq",
            "value": true
          }
        },
        {
          "then": "lock",
          "when": {
            "all": [
              {
                "input": "failed_attempts",
                "op": "gt",
                "value": 5
              },
              {
                "input": "window_minutes",
                "op": "le",
                "value": 15
              }
            ]
          }
        }
      ],
      "summary": "\"After 5 failed attempts\" means the account locks once more than 5 failures have happened, so the 5th alone does not lock.",
      "title": "Lock only after more than 5 failures"
    }
  ],
  "supported": true,
  "vocabulary": {
    "inputs": [
      {
        "boundaries": [
          5
        ],
        "kind": "int",
        "label": "Failed login attempts in the window",
        "max": 7,
        "min": 0,
        "name": "failed_attempts"
      },
      {
        "boundaries": [
          15
        ],
        "kind": "int",
        "label": "Minutes between first and last failed attempt",
        "max": 20,
        "min": 0,
        "name": "window_minutes"
      },
      {
        "kind": "bool",
        "label": "Account is an admin account",
        "name": "is_admin"
      }
    ],
    "outcomes": [
      "lock",
      "no lock"
    ]
  },
  "model": "claude-sonnet-5-5",
  "at": "2026-12-20T09:16:41.372Z"
};

export const SAMPLES: Sample[] = [
  { id: "refund", title: "Refund window", summary: "[Fork sample] Refund window", description: REFUND_TEXT, extraction: REFUND_EXTRACTION },
  { id: "shipping", title: "Free shipping", summary: "[Fork sample] Free shipping", description: SHIPPING_TEXT, extraction: SHIPPING_EXTRACTION },
  { id: "lockout", title: "Account lockout", summary: "[Fork sample] Account lockout", description: LOCKOUT_TEXT, extraction: LOCKOUT_EXTRACTION },
];

/** The sources an issue created from this sample yields: the same `issueText` the job uses, so the hashes match. */
export function sampleSources(s: Sample): SourceText[] {
  return [{ kind: "issue", text: issueText(s.summary, s.description) }];
}

/** The description as an ADF document for Jira's create-issue call (T-20): one paragraph per line of text. */
export function descriptionAdf(s: Sample) {
  return {
    type: "doc",
    version: 1,
    content: s.description
      .split(/\n+/)
      .filter((line) => line.trim())
      .map((line) => ({ type: "paragraph", content: [{ type: "text", text: line }] })),
  };
}

let byHash: Map<string, Sample> | undefined;
/** The bundled sample whose source hash is `hash`, if any. */
export function findSample(hash: string): Sample | undefined {
  byHash ??= new Map(SAMPLES.map((s) => [hashSources(sampleSources(s)), s]));
  return byHash.get(hash);
}
