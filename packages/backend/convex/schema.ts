import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { riderContentFields, riderStatusValue } from "./lib/riderSchema";
import { artistOrganizationTypeValue } from "./lib/organizationType";
import { scheduleBlockTypeValue } from "./lib/scheduleBlockTypes";
import {
  nightSourceValue,
  nightStatusValue,
  timeWindowValue,
  usualEveningsValue,
} from "./lib/crewNightValues";
import { userStatusValue } from "./lib/userStatus";
import { eventSeriesPositionTemplateValue } from "./lib/eventSeriesPositions";
import { artistNeedActTypeValue, artistNeedTypeValue } from "./lib/artistNeedTypes";
import { bookingPriceValue } from "./lib/bookingPrice";
import { eventGroupKindValue } from "./lib/eventGroupKind";
import { emailTemplateValue, notificationTemplateValue } from "./lib/emailTemplateValue";
import {
  inventoryLifecycleValue,
  itemHistoryKindValue,
  retirementReasonValue,
  retirementValue,
} from "./lib/inventoryLifecycle";
import {
  checklistTreeFields,
  hashAnswerValue,
  hashCheckStatusValue,
  hashDateFields,
  hashFlagReasonValue,
  hashLiveDateStatusValue,
  hashPhotoFields,
  hashStandingValue,
} from "./lib/hashingValues";

const publicBucketValue = v.union(
  v.literal("lighting"),
  v.literal("sound"),
  v.literal("backline"),
  v.literal("environmental"),
  v.literal("staging"),
  v.literal("misc"),
);

/** Titled link for manuals, GDTF, DMX PDFs, etc. */
const resourceLinkValue = v.object({
  title: v.string(),
  url: v.string(),
});

const categoryMetadataValue = v.object({
  lighting: v.optional(
    v.object({
      gdtfUrls: v.optional(v.array(resourceLinkValue)),
      dmxModes: v.optional(v.array(v.string())),
      powerDrawWatts: v.optional(v.number()),
      wireless: v.optional(v.boolean()),
      battery: v.optional(v.boolean()),
      highCri: v.optional(v.boolean()),
    }),
  ),
});

const invoiceGroupTypeValue = v.union(
  v.literal("vso"),
  v.literal("house"),
  v.literal("department"),
  v.literal("individual"),
);

const invoiceStatusValue = v.union(
  v.literal("draft"),
  v.literal("finalized"),
  v.literal("void"),
);
const clientApprovalStatusValue = v.union(
  v.literal("pending"),
  v.literal("approved"),
  v.literal("changes_requested"),
);

const invoiceRevisionKindValue = v.union(
  /** Staff sent this version to the client: the first send, or a reply to a change request. */
  v.literal("sent"),
  /** The client asked for changes to this version; the note is their request. */
  v.literal("changes_requested"),
  /** The client approved this version. */
  v.literal("approved"),
  /** Staff changed an approved quote and sent it back for approval. */
  v.literal("reapproval_requested"),
  /** Staff changed an approved quote and kept the approval, with a reason. */
  v.literal("change_kept_approval"),
  /** Staff changed an approved quote and discounted it back to the approved total. */
  v.literal("matched_approval"),
  /** Staff settled it after the event: the final invoice the client pays. */
  v.literal("final"),
);

const equipmentPricingModeValue = v.union(v.literal("subsidized"), v.literal("nonSubsidized"));
const crewRateModeValue = v.union(
  v.literal("normal"),
  v.literal("lead"),
  v.literal("custom"),
  v.literal("ot"),
);
/** Per-user compensation rate mode (event crew cost). Missing/legacy ⇒ custom. */
const userCompensationRateModeValue = v.union(
  v.literal("normal"),
  v.literal("lead"),
  v.literal("custom"),
);
const payrollMethodValue = v.union(v.literal("stanford"), v.literal("external"));
/** Mirrors the crew application `stanfordPosition` field. */
const stanfordPositionValue = v.union(
  v.literal("undergrad"),
  v.literal("coterm"),
  v.literal("masters"),
  v.literal("phd"),
  v.literal("postdoc"),
  v.literal("other"),
);
const discountTypeValue = v.union(v.literal("amount"), v.literal("percent"));

const invoiceLineSectionValue = v.union(
  v.literal("equipment_package"),
  v.literal("equipment_type"),
  v.literal("external_rental"),
  v.literal("artist"),
  v.literal("crew"),
  v.literal("fee"),
);

const eventStatusValue = v.union(
  v.literal("tentative"),
  v.literal("logistics"),
  v.literal("scheduling"),
  v.literal("ready"),
  v.literal("cancelled"),
  v.literal("draft"),
  v.literal("active"),
  v.literal("completed"),
);

const eventVisibilityValue = v.union(
  v.literal("public"),
  v.literal("internal"),
  v.literal("informational"),
);

const eventTimelineBlockTypeValue = scheduleBlockTypeValue;

const userTeamValue = v.union(
  v.literal("Sound"),
  v.literal("Lights"),
  v.literal("Design"),
  v.literal("Marketing"),
  v.literal("Operations"),
);
const userVerticalValue = v.union(
  v.literal("Operations"),
  v.literal("Crew"),
  v.literal("Trivia"),
  v.literal("Marketing"),
);

const userDisciplineValue = v.union(
  v.literal("Sound"),
  v.literal("Lights"),
  v.literal("Design"),
  v.literal("Photography"),
  v.literal("Videography"),
);

const marketingDesignLinkValue = v.object({
  label: v.string(),
  url: v.string(),
  /** Optional icon id: custom `partiful` or a Phosphor name (e.g. InstagramLogo). */
  icon: v.optional(v.string()),
});

const marketingDesignStatusValue = v.union(
  v.literal("draft"),
  v.literal("ready"),
  v.literal("published"),
);

const marketingPublishJobStatusValue = v.union(
  v.literal("queued"),
  v.literal("processing"),
  v.literal("completed"),
  v.literal("failed"),
);

const organizationTypeValue = v.union(
  v.literal("arbor_internal"),
  v.literal("band"),
  v.literal("dj"),
  v.literal("singer_songwriter"),
  v.literal("other"),
);

const marketingPostKindValue = v.union(v.literal("case_study"), v.literal("blog"));

const shortLinkExpiryModeValue = v.union(
  v.literal("none"),
  v.literal("manual"),
  v.literal("event_plus_30_days"),
);

const marketingFeaturedStatValue = v.object({
  label: v.string(),
  value: v.string(),
});

const eventArtifactTypeValue = v.union(
  v.literal("note"),
  v.literal("instruction"),
  v.literal("document"),
  v.literal("pull_list"),
);

const eventExpenseStatusValue = v.union(
  v.literal("draft"),
  v.literal("submitted"),
  v.literal("approved"),
  v.literal("paid"),
);

/** Rendered-PDF lifecycle for a warehouse print job. */
const printJobStatusValue = v.union(
  v.literal("pending"),
  v.literal("ready"),
  v.literal("printing"),
  v.literal("printed"),
  v.literal("failed"),
);

/** What a print job prints. Absent on rows from before files and posters could print. */
const printJobKindValue = v.union(
  v.literal("brief"),
  v.literal("event_file"),
  v.literal("poster"),
);

const rentalFulfillmentModeValue = v.union(v.literal("delivery"), v.literal("will_call"));

/** Stage box an instrument group plugs into (AES50 A / B). */
export const snakeIdValue = v.union(v.literal("A"), v.literal("B"));

/**
 * A crew's own WING snapshot used as the show file's starting point (blueprint)
 * in place of Arbor's built-in Default.snap. Lives in Convex file storage; set
 * per venue (nested spaces inherit it) or per event (wins over the venue).
 */
export const showTemplateValue = v.object({
  storageId: v.id("_storage"),
  fileName: v.string(),
  uploadedAt: v.number(),
  uploadedByName: v.optional(v.string()),
  /** What `checkStartingFile` read off it, for the Studio to show. */
  summary: v.object({
    format: v.string(),
    fxEngines: v.array(
      v.object({ slot: v.number(), model: v.string(), reserved: v.optional(v.boolean()) }),
    ),
    hasCompactSurface: v.boolean(),
    namedBuses: v.array(v.string()),
    reverbBuses: v.optional(v.array(v.number())),
    talkback: v.optional(v.object({ strip: v.number(), localInput: v.optional(v.number()) })),
  }),
  notes: v.array(v.string()),
});

/** Desk group (DCA) a show-file row rolls up into — a rider source family. */
export const deskGroupValue = v.union(
  v.literal("drums"),
  v.literal("percussion"),
  v.literal("bass"),
  v.literal("guitar"),
  v.literal("keys"),
  v.literal("vocals"),
  v.literal("strings"),
  v.literal("winds"),
  v.literal("playback"),
  v.literal("utility"),
);

/** One night row's hand edits in the Show File Studio (`@arbor/show-file` `PatchRowEdit`). */
export const patchRowEditValue = v.object({
  key: v.string(),
  name: v.optional(v.string()),
  snake: v.optional(snakeIdValue),
  port: v.optional(v.number()),
  stereo: v.optional(v.boolean()),
  phantom: v.optional(v.boolean()),
  group: v.optional(deskGroupValue),
  color: v.optional(v.number()),
  removed: v.optional(v.boolean()),
});

/** A crew write-in input no rider lists (`@arbor/show-file` `CustomInput`). */
export const customInputValue = v.object({
  id: v.string(),
  name: v.string(),
  sourceKey: v.optional(v.string()),
  stereo: v.optional(v.boolean()),
  phantom: v.optional(v.boolean()),
  di: v.optional(v.boolean()),
  bands: v.optional(v.array(v.string())),
});

/** One vocal row's FX switches (`@arbor/show-file` `VocalFxSetting`); unset means on. */
export const vocalFxSettingValue = v.object({
  key: v.string(),
  pitchCorrection: v.optional(v.boolean()),
  deEsser: v.optional(v.boolean()),
});

/**
 * Wing show-file patch plan for one event: whether the second snake is out
 * tonight, whether band scenes scope to changes, and the crew's hand edits
 * over the generated patch.
 *
 * `sides` is retained for backward compatibility with plans saved before the
 * patch was family-packed; placement is deterministic now, so it is unused.
 */
export const patchPlanValue = v.object({
  secondSnake: v.boolean(),
  /** Scope band scenes to what changes (default true). */
  scopeScenes: v.optional(v.boolean()),
  sides: v.optional(
    v.object({
      vox: v.optional(snakeIdValue),
      guitar: v.optional(snakeIdValue),
      bass: v.optional(snakeIdValue),
      flex: v.optional(snakeIdValue),
      keys: v.optional(snakeIdValue),
      drums: v.optional(snakeIdValue),
    }),
  ),
  edits: v.optional(
    v.object({
      rows: v.optional(v.array(patchRowEditValue)),
      custom: v.optional(v.array(customInputValue)),
    }),
  ),
  /** How the night lands on the USER1 faders (`@arbor/show-file` `FaderSetup`). */
  faders: v.optional(
    v.object({
      preset: v.optional(v.union(v.literal("smart"), v.literal("dcas"), v.literal("channels"))),
      custom: v.optional(
        v.array(
          v.union(
            v.object({ kind: v.literal("dca"), group: v.string() }),
            v.object({ kind: v.literal("channel"), key: v.string() }),
            v.object({ kind: v.literal("empty") }),
          ),
        ),
      ),
    }),
  ),
  /** The crew's FX choices (`@arbor/show-file` `PatchFx`): per vocal, which effects are off. */
  fx: v.optional(
    v.object({
      vocals: v.optional(v.array(vocalFxSettingValue)),
    }),
  ),
});

const crewAvailabilityResponseStatusValue = v.union(
  v.literal("yes"),
  v.literal("partial"),
  v.literal("only_if_necessary"),
  v.literal("no"),
);

const crewAvailabilityPartialWindowValue = v.object({
  scheduleBlockId: v.optional(v.id("eventScheduleBlocks")),
  startsAt: v.number(),
  endsAt: v.number(),
  notes: v.optional(v.string()),
});

/** A time the crew member is busy (a class, another gig) — the inverse of a partial window. */
const crewAvailabilityBusyWindowValue = v.object({
  startsAt: v.number(),
  endsAt: v.number(),
  notes: v.optional(v.string()),
});

const eventPullListSourceValue = v.union(
  v.literal("manual"),
  v.literal("invoice_package"),
  v.literal("invoice_type"),
);

const eventPullListLineKindValue = v.union(v.literal("type"), v.literal("package"));

const rentalFulfillmentDirectionValue = v.union(v.literal("outbound"), v.literal("return"));

const rentalFulfillmentStatusValue = v.union(v.literal("in_progress"), v.literal("completed"));

const rentalOutboundStatusValue = v.union(
  v.literal("pending"),
  v.literal("scanned"),
  v.literal("replace"),
  v.literal("no_tag"),
  v.literal("removed"),
);

const rentalReturnStatusValue = v.union(
  v.literal("pending"),
  v.literal("scanned"),
  v.literal("no_tag"),
  v.literal("missing"),
  v.literal("damaged"),
  v.literal("manual"),
);

const damageReportScopeValue = v.union(
  v.literal("this_only"),
  v.literal("all_including_children"),
  v.literal("children_only"),
  v.literal("some_children"),
);

const damageReportOperabilityValue = v.union(
  v.literal("functional"),
  v.literal("needs_repair"),
);

const damageReportStatusValue = v.union(
  v.literal("open"),
  v.literal("in_progress"),
  v.literal("resolved"),
);

const commentSubjectTypeValue = v.union(
  v.literal("event"),
  v.literal("damage_batch"),
  v.literal("event_request"),
);

const immichAlbumEntityTypeValue = v.union(v.literal("band"), v.literal("event"));

const immichAssetTypeValue = v.union(v.literal("IMAGE"), v.literal("VIDEO"));

const eventBandParticipationRoleValue = v.union(
  v.literal("headliner"),
  v.literal("support"),
  v.literal("other"),
);

const paymentProofMethodValue = v.union(
  v.literal("assu_epay"),
  v.literal("ijournal"),
  v.literal("granted_transfer"),
);

const paymentProofSubmissionStatusValue = v.union(
  v.literal("active"),
  v.literal("invalidated"),
);

const bandPaymentPricingModeValue = v.union(
  v.literal("per_member_hourly"),
  v.literal("fixed_total"),
);

const bandPaymentStatusValue = v.union(
  v.literal("draft"),
  v.literal("pending_onboarding"),
  v.literal("pending_payee"),
  v.literal("pending_email"),
  v.literal("awaiting_confirmation"),
  v.literal("confirmed"),
  v.literal("paid"),
  v.literal("cancelled"),
);

const dashboardKeyValue = v.union(v.literal("crewHome"), v.literal("adminHome"));

export default defineSchema({
  inventoryCategories: defineTable({
    key: v.string(),
    label: v.string(),
    publicBucket: v.optional(publicBucketValue),
    sortOrder: v.optional(v.number()),
    active: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_key", ["key"])
    .index("by_active", ["active"]),

  capabilityDefinitions: defineTable({
    key: v.string(),
    label: v.string(),
    description: v.optional(v.string()),
    category: v.optional(v.string()),
    sortOrder: v.optional(v.number()),
    active: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_key", ["key"])
    .index("by_category", ["category"])
    .index("by_active", ["active"]),

  inventoryTypes: defineTable({
    name: v.string(),
    /** Public/marketing copy; markdown supported in the app UI. */
    description: v.optional(v.string()),
    category: v.string(),
    manufacturer: v.optional(v.string()),
    model: v.string(),
    msrpUsd: v.optional(v.number()),
    rentalPriceUsd: v.optional(v.number()),
    subsidizedRentalPriceUsd: v.optional(v.number()),
    nonSubsidizedRentalPriceUsd: v.optional(v.number()),
    manualUrls: v.array(resourceLinkValue),
    tips: v.optional(v.string()),
    capabilities: v.array(v.string()),
    iconImageUrl: v.optional(v.string()),
    promoImageUrl: v.optional(v.string()),
    categoryMetadata: v.optional(categoryMetadataValue),
    publicListing: v.optional(v.boolean()),
    publicProfile: v.optional(v.boolean()),
    publicSlug: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_name", ["name"])
    .index("by_category", ["category"])
    .index("by_publicSlug", ["publicSlug"])
    .index("by_publicListing", ["publicListing"]),

  storageLocations: defineTable({
    name: v.string(),
    parentId: v.optional(v.id("storageLocations")),
    path: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_parentId", ["parentId"])
    .index("by_path", ["path"]),

  venues: defineTable({
    name: v.string(),
    nicknames: v.optional(v.array(v.string())),
    parentId: v.optional(v.id("venues")),
    path: v.string(),
    kind: v.union(v.literal("building"), v.literal("indoor"), v.literal("outdoor")),
    /** The house desk's show-file starting point; nested spaces inherit it. */
    showTemplate: v.optional(showTemplateValue),
    venueType: v.string(),
    capacity: v.optional(v.number()),
    address: v.optional(v.string()),
    googleMapsUrl: v.optional(v.string()),
    notesJson: v.optional(v.string()),
    circuits: v.optional(
      v.array(
        v.object({
          label: v.string(),
          voltage: v.number(),
          amperage: v.number(),
        }),
      ),
    ),
    documentationLinks: v.optional(
      v.array(
        v.object({
          title: v.string(),
          url: v.string(),
        }),
      ),
    ),
    files: v.optional(
      v.array(
        v.object({
          title: v.string(),
          r2Key: v.string(),
          fileName: v.string(),
          contentType: v.string(),
        }),
      ),
    ),
    contactName: v.optional(v.string()),
    contactEmail: v.optional(v.string()),
    contactPhone: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_parentId", ["parentId"])
    .index("by_showTemplateStorageId", ["showTemplate.storageId"])
    .index("by_path", ["path"]),

  /** Singleton row: global copy for public /e/[assetId] Lost & Found (staff-edited). */
  lostFoundSettings: defineTable({
    instructions: v.optional(v.string()),
    contactEmail: v.optional(v.string()),
    infoUrl: v.optional(v.string()),
    updatedAt: v.number(),
  }),

  /**
   * The CoHo gift cards crew use for meals. `secureToken` is a bearer secret:
   * it is write-only (never returned to clients) and read only by the refresh
   * action. Cards are added and removed in Ops Center settings.
   */
  cohoGiftCards: defineTable({
    label: v.string(),
    secureToken: v.string(),
    cardNumber: v.optional(v.string()),
    balanceUsd: v.optional(v.number()),
    lastCheckedAt: v.optional(v.number()),
    /** Set when this card's low-balance alert sent; cleared once it recovers. */
    lowBalanceNotifiedAt: v.optional(v.number()),
    /** Last refresh failure, for admin visibility; cleared on the next success. */
    lastError: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }),

  /** Singleton row: Ops Center settings for the CoHo gift card alerts. */
  cohoGiftCardSettings: defineTable({
    /** Low-balance alert recipients; external addresses are allowed. */
    alertRecipients: v.array(v.string()),
    lowBalanceThresholdUsd: v.number(),
    updatedAt: v.number(),
  }),

  /** Singleton row: Ops Center settings for who hears when a cart event goes Ready. */
  golfCartSettings: defineTable({
    /** Notified when a cart event moves to Ready; external addresses are allowed. */
    alertRecipients: v.array(v.string()),
    updatedAt: v.number(),
  }),

  /** Singleton row: Ops Center settings for who is notified when crew finish onboarding. */
  crewOnboardingSettings: defineTable({
    /** Always notified; external addresses are allowed. */
    alertRecipients: v.array(v.string()),
    /** Notified only for Stanford-payroll hires (HR / Federal Work-Study). */
    stanfordPayrollRecipients: v.array(v.string()),
    updatedAt: v.number(),
  }),

  inventoryItems: defineTable({
    /** Tag / identifier. Optional: an asset may be tracked by serial alone. */
    assetId: v.optional(v.string()),
    serialNumber: v.optional(v.string()),
    typeId: v.id("inventoryTypes"),
    storageLocationId: v.optional(v.id("storageLocations")),
    containedInAssetId: v.optional(v.id("inventoryItems")),
    /** Legacy free-text status; `migrateInventoryItemStatus` moves it to `lifecycle` / `condition`. */
    status: v.optional(v.string()),
    /** Free-text condition note ("scuffed corner, works"). */
    condition: v.optional(v.string()),
    /** Absent means `active`. */
    lifecycle: v.optional(inventoryLifecycleValue),
    /** Set while `lifecycle` is `retired`. */
    retirement: v.optional(retirementValue),
    /** Open + in-progress damage reports on this unit, kept by `damageReports`. */
    openDamageCount: v.optional(v.number()),
    /** Tags (current and previous), serial and type words, for the search index. */
    searchText: v.optional(v.string()),
    notes: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_assetId", ["assetId"])
    .index("by_typeId", ["typeId"])
    .index("by_storageLocationId", ["storageLocationId"])
    .index("by_containedInAssetId", ["containedInAssetId"])
    .searchIndex("search_searchText", { searchField: "searchText" }),

  /**
   * A tag an item used to carry before it was relabeled. Scans and the public
   * page still resolve it to the item, and no other item may take it.
   */
  inventoryAssetIdAliases: defineTable({
    assetId: v.string(),
    inventoryItemId: v.id("inventoryItems"),
    createdAt: v.number(),
  })
    .index("by_assetId", ["assetId"])
    .index("by_inventoryItemId", ["inventoryItemId"]),

  /** Lifecycle changes on an item: retired, reinstated, retagged, into and out of repair. */
  inventoryItemHistory: defineTable({
    inventoryItemId: v.id("inventoryItems"),
    kind: itemHistoryKindValue,
    reason: v.optional(retirementReasonValue),
    fromAssetId: v.optional(v.string()),
    toAssetId: v.optional(v.string()),
    notes: v.optional(v.string()),
    damageReportId: v.optional(v.id("damageReports")),
    actorUserId: v.string(),
    at: v.number(),
  }).index("by_inventoryItemId_and_at", ["inventoryItemId", "at"]),

  inventoryPackages: defineTable({
    name: v.string(),
    description: v.optional(v.string()),
    packagePriceCents: v.number(),
    subsidizedPackagePriceUsd: v.optional(v.number()),
    nonSubsidizedPackagePriceUsd: v.optional(v.number()),
    active: v.boolean(),
    publicListing: v.optional(v.boolean()),
    /** Browse section on public package pages; required when publicListing is true (set via admin UI). */
    publicBucket: v.optional(publicBucketValue),
    publicHeroImageUrl: v.optional(v.string()),
    publicSlug: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_name", ["name"])
    .index("by_active", ["active"])
    .index("by_publicSlug", ["publicSlug"])
    .index("by_publicListing", ["publicListing"]),

  inventoryPackageItems: defineTable({
    packageId: v.id("inventoryPackages"),
    typeId: v.id("inventoryTypes"),
    quantity: v.number(),
    /**
     * When set, this line belongs to an exclusive package option (catalog display).
     * Omit for always-included BOM lines used by quotes/pull lists/fulfillment today.
     */
    optionId: v.optional(v.id("inventoryPackageOptions")),
    /** Package-BOM role within an option — not an inventory type attribute. */
    role: v.optional(v.union(v.literal("primary"), v.literal("accessory"))),
    sortOrder: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_packageId", ["packageId"])
    .index("by_typeId", ["typeId"]),

  /**
   * Unnamed content unit within a package.
   * One option = always included; two or more = exclusive pick (catalog-only until #116).
   * BOM lines live on `inventoryPackageItems` with `optionId` set.
   */
  inventoryPackageOptionGroups: defineTable({
    packageId: v.id("inventoryPackages"),
    /** @deprecated Unused — content units are unnamed. Kept optional for existing rows. */
    name: v.optional(v.string()),
    /** How many units of the chosen/included option this package includes. */
    quantity: v.number(),
    sortOrder: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_packageId", ["packageId"]),

  inventoryPackageOptions: defineTable({
    optionGroupId: v.id("inventoryPackageOptionGroups"),
    /** Optional label; UI falls back to the primary type name. */
    name: v.optional(v.string()),
    sortOrder: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_optionGroupId", ["optionGroupId"]),

  invoiceGroups: defineTable({
    name: v.string(),
    /** Lowercased/trimmed name for exact reuse. Optional until backfill. */
    normalizedName: v.optional(v.string()),
    type: invoiceGroupTypeValue,
    equipmentPricingMode: v.optional(equipmentPricingModeValue),
    active: v.boolean(),
    lastUsedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_name", ["name"])
    .index("by_normalizedName", ["normalizedName"])
    .index("by_active", ["active"]),

  /** Alternate names for a host org (e.g. "OSE" → "Office of Student Engagement"). */
  invoiceGroupAliases: defineTable({
    groupId: v.id("invoiceGroups"),
    alias: v.string(),
    normalizedAlias: v.string(),
    source: v.union(v.literal("manual"), v.literal("merge"), v.literal("rename")),
    createdAt: v.number(),
  })
    .index("by_groupId", ["groupId"])
    .index("by_normalizedAlias", ["normalizedAlias"]),

  /** Shared person identity for billing contacts (email-keyed). */
  invoicePeople: defineTable({
    email: v.string(),
    firstName: v.optional(v.string()),
    lastName: v.optional(v.string()),
    phone: v.optional(v.string()),
    active: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_email", ["email"]),

  invoiceContacts: defineTable({
    groupId: v.optional(v.id("invoiceGroups")),
    personId: v.optional(v.id("invoicePeople")),
    /** @deprecated Migrated to firstName/lastName. */
    name: v.optional(v.string()),
    firstName: v.optional(v.string()),
    lastName: v.optional(v.string()),
    email: v.optional(v.string()),
    phone: v.optional(v.string()),
    active: v.boolean(),
    lastUsedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_email", ["email"])
    .index("by_groupId", ["groupId"])
    .index("by_personId", ["personId"])
    .index("by_active", ["active"]),

  invoiceSettings: defineTable({
    key: v.string(),
    crewNormalRateUsd: v.optional(v.number()),
    crewLeadRateUsd: v.optional(v.number()),
    crewOtRateUsd: v.optional(v.number()),
    crewCostBufferPercent: v.optional(v.number()),
    termsAndConditionsMarkdown: v.optional(v.string()),
    termsVersion: v.optional(v.string()),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),

  invoiceFeeDefinitions: defineTable({
    key: v.string(),
    label: v.string(),
    description: v.optional(v.string()),
    defaultAmountUsd: v.optional(v.number()),
    active: v.boolean(),
    sortOrder: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_key", ["key"])
    .index("by_active", ["active"]),

  invoiceTerms: defineTable({
    label: v.string(),
    version: v.string(),
    markdown: v.string(),
    active: v.boolean(),
    /** Ticked on every new quote, so the first send never waits on terms. */
    isDefault: v.optional(v.boolean()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_active", ["active"])
    .index("by_label", ["label"]),

  invoices: defineTable({
    invoiceNumber: v.string(),
    /**
     * `draft` is not sent, `finalized` is sent to the client, `void` is
     * cancelled. Read the send state with `quoteSentAt`
     * (`lib/quoteSendState.ts`), which also knows quotes shared before sends
     * were recorded. Settling the bill after the event is `billingFinalizedAt`.
     */
    status: invoiceStatusValue,
    /** What a void quote was before, so restoring it puts it back there. */
    statusBeforeVoid: v.optional(v.union(v.literal("draft"), v.literal("finalized"))),
    issueDate: v.string(),
    dueDate: v.optional(v.string()),
    managerUserId: v.string(),
    managerName: v.string(),
    managerEmail: v.optional(v.string()),

    groupId: v.optional(v.id("invoiceGroups")),
    contactId: v.optional(v.id("invoiceContacts")),
    clientGroupName: v.optional(v.string()),
    clientGroupType: v.optional(invoiceGroupTypeValue),
    clientContactName: v.optional(v.string()),
    clientEmail: v.optional(v.string()),
    clientPhone: v.optional(v.string()),
    clientAddressLine1: v.optional(v.string()),
    clientAddressLine2: v.optional(v.string()),
    clientCity: v.optional(v.string()),
    clientState: v.optional(v.string()),
    clientPostalCode: v.optional(v.string()),

    equipmentPricingMode: equipmentPricingModeValue,
    crewRateMode: crewRateModeValue,
    discountType: discountTypeValue,
    discountValue: v.number(),
    discountAmountUsd: v.number(),
    discountWarning: v.optional(v.string()),

    equipmentSubtotalUsd: v.number(),
    externalRentalsSubtotalUsd: v.number(),
    artistsSubtotalUsd: v.number(),
    crewSubtotalUsd: v.number(),
    feesSubtotalUsd: v.number(),
    subtotalUsd: v.number(),
    totalUsd: v.number(),

    notes: v.optional(v.string()),
    termsIds: v.optional(v.array(v.id("invoiceTerms"))),
    /** @deprecated Use termsIds. Kept for existing invoices until backfilled. */
    termsId: v.optional(v.id("invoiceTerms")),
    additionalTermsMarkdown: v.optional(v.string()),

    clientApprovalStatus: v.optional(clientApprovalStatusValue),
    publicApprovalToken: v.optional(v.string()),
    publicApprovalTokenExpiresAt: v.optional(v.number()),
    sourceEventRequestId: v.optional(v.id("eventRequests")),
    /** The latest send to the client: an email, the request portal, or a shared link. A withdraw clears it. */
    clientReviewReadyAt: v.optional(v.number()),
    /** Manager message included in the quote-ready email to the client. */
    clientReadyMessage: v.optional(v.string()),
    approvedAt: v.optional(v.number()),
    changesRequestedAt: v.optional(v.number()),
    clientApprovalNote: v.optional(v.string()),
    clientApprovalSignedName: v.optional(v.string()),
    paymentFinanceContactEmail: v.optional(v.string()),
    clientIsPaymentSubmitter: v.optional(v.boolean()),
    paymentSubmitterName: v.optional(v.string()),
    paymentSubmitterEmail: v.optional(v.string()),
    payingPartyNotifiedEmail: v.optional(v.string()),
    payingPartyNotifiedAt: v.optional(v.number()),
    termsVersionAccepted: v.optional(v.string()),
    termsAcceptedAt: v.optional(v.number()),

    paymentReceivedAt: v.optional(v.number()),
    paymentReceivedByUserId: v.optional(v.string()),
    /** When staff recorded it; `paymentReceivedAt` is the day the money landed (may be earlier). */
    paymentRecordedAt: v.optional(v.number()),
    /** What staff say landed, when they entered it; the invoice total plus late fees is what was owed. */
    paymentReceivedAmountUsd: v.optional(v.number()),
    /** Free text: the method and/or reference ("ASSU ePay 24278", "check #118"). */
    paymentReceivedReference: v.optional(v.string()),
    /** The last time an admin undid "received", and who. Cleared by the next mark received. */
    paymentUndoneAt: v.optional(v.number()),
    paymentUndoneByUserId: v.optional(v.string()),
    paymentReceiptStorageFileId: v.optional(v.id("_storage")),
    publicQuoteLastOpenedAt: v.optional(v.number()),
    publicQuoteOpenCount: v.optional(v.number()),

    billableOccurrenceCountAtSave: v.optional(v.number()),

    /** The revision the client last approved (see `invoiceRevisions`). */
    approvedRevisionId: v.optional(v.id("invoiceRevisions")),
    /** That revision's total, denormalized for lists. */
    approvedTotalUsd: v.optional(v.number()),

    /**
     * An approved quote is an estimate until staff settle it after the event
     * (hours final): then it's the final invoice, and payment opens. Distinct
     * from `status: "finalized"`, which means sent/published.
     */
    billingFinalizedAt: v.optional(v.number()),
    billingFinalizedByName: v.optional(v.string()),
    /** Payment opened before the final invoice (a deposit or prepayment), with why. */
    paymentOpenedEarlyAt: v.optional(v.number()),
    paymentOpenedEarlyByName: v.optional(v.string()),
    paymentOpenedEarlyNote: v.optional(v.string()),

    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_invoiceNumber", ["invoiceNumber"])
    .index("by_status", ["status"])
    .index("by_status_and_createdAt", ["status", "createdAt"])
    .index("by_clientApprovalStatus", ["clientApprovalStatus"])
    .index("by_publicApprovalToken", ["publicApprovalToken"])
    .index("by_sourceEventRequestId", ["sourceEventRequestId"])
    .index("by_clientEmail", ["clientEmail"])
    .index("by_createdAt", ["createdAt"])
    .index("by_groupId", ["groupId"])
    .index("by_paymentReceivedAt", ["paymentReceivedAt"])
    .index("by_clientApprovalStatus_and_paymentReceivedAt", ["clientApprovalStatus", "paymentReceivedAt"])
    .index("by_approvedAt", ["approvedAt"])
    /** Global search (⌘K): by number ("PwWq" finds ALINV-PwWqpa9) or billing host. */
    .searchIndex("search_invoiceNumber", { searchField: "invoiceNumber" })
    .searchIndex("search_clientGroupName", { searchField: "clientGroupName" }),

  /**
   * What a quote looked like at each point that matters: each time staff sent
   * it, each time the client asked for changes or approved it, and each change
   * after an approval (sent back for re-approval, or kept with a reason).
   * Immutable snapshots, in the amounts the client saw, so "what did they ask
   * for, and what did they agree to?" always has an answer.
   */
  invoiceRevisions: defineTable({
    invoiceId: v.id("invoices"),
    /** 1, 2, 3… per invoice. */
    number: v.number(),
    kind: invoiceRevisionKindValue,
    totalUsd: v.number(),
    subtotalUsd: v.number(),
    discountAmountUsd: v.number(),
    lines: v.array(
      v.object({
        section: invoiceLineSectionValue,
        label: v.string(),
        quantity: v.number(),
        quantityDetail: v.optional(v.string()),
        rateUsd: v.number(),
        amountUsd: v.number(),
        provider: v.optional(v.string()),
        detailNote: v.optional(v.string()),
        notes: v.optional(v.string()),
        memberCount: v.optional(v.number()),
        performanceHours: v.optional(v.number()),
        crewSource: v.optional(v.literal("manual")),
        /**
         * What a package line's printed note is made of (its original rate,
         * the exclusion discount, the excluded type ids). Compared in place
         * of the note, whose wording follows inventory names. Staff only.
         */
        detailKey: v.optional(v.string()),
        /** The lineup position an artist line stands for, so a booking can find its line here. Staff only. */
        needId: v.optional(v.id("eventArtistNeeds")),
      }),
    ),
    /**
     * The terms this version went out with. Set on every version recorded
     * since quotes are served from what was sent: with it, the version is a
     * full copy of what the client sees (`lib/quoteClientCopy.ts`). Older
     * versions hold amounts only, and their quote is still served live.
     */
    terms: v.optional(
      v.object({
        ids: v.array(v.id("invoiceTerms")),
        additionalMarkdown: v.optional(v.string()),
      }),
    ),
    /** The quote's own notes as this version went out (`invoices.notes`), part of the same copy. */
    quoteNotes: v.optional(v.string()),
    /**
     * What the lineup has changed about this version's artist lines since it
     * was recorded, by the line's place in `lines`: the name a booking gave
     * it, and the position it stands for after acts were moved. The client's
     * copy shows them, and `lines` keeps what was recorded. See
     * `lib/quoteClientCopy.ts`.
     */
    lineupChanges: v.optional(
      v.array(
        v.object({
          line: v.number(),
          needId: v.optional(v.id("eventArtistNeeds")),
          label: v.optional(v.string()),
        }),
      ),
    ),
    /**
     * Why it changed (required when staff keep an approval), the client's
     * change request, or staff's message when sending it.
     */
    note: v.optional(v.string()),
    /**
     * Who made it: the client's signed name for approvals, the client contact
     * for change requests, else the staff member.
     */
    actorName: v.optional(v.string()),
    actorUserId: v.optional(v.string()),
    /**
     * Approved (or changes requested) before revisions existed: snapshotted
     * later, so it shows the quote as it stood then rather than as it was seen.
     */
    recordedLate: v.optional(v.boolean()),
    createdAt: v.number(),
  }).index("by_invoiceId_and_number", ["invoiceId", "number"]),

  invoiceLineItems: defineTable({
    invoiceId: v.id("invoices"),
    section: invoiceLineSectionValue,
    order: v.number(),
    provider: v.optional(v.string()),
    label: v.string(),
    notes: v.optional(v.string()),
    quantity: v.number(),
    rateUsd: v.number(),
    amountUsd: v.number(),
    packageId: v.optional(v.id("inventoryPackages")),
    typeId: v.optional(v.id("inventoryTypes")),
    /** Types excluded from a package line (ala-carte discount applied). */
    excludedTypeIds: v.optional(v.array(v.id("inventoryTypes"))),
    /** Catalog package rate before exclusion discount. */
    packageOriginalRateUsd: v.optional(v.number()),
    /** Staff-editable discount for excluded package contents. */
    packageExclusionDiscountUsd: v.optional(v.number()),
    feeDefinitionId: v.optional(v.id("invoiceFeeDefinitions")),
    equipmentQuantityBasis: v.optional(v.union(v.literal("total"), v.literal("per_occurrence"))),
    /** Band/DJ org for artist lines — omitted for TBD / undetermined rows. */
    organizationId: v.optional(v.string()),
    /**
     * Artist lines: the linked day/event this slot belongs to on multi-day
     * bookings, so TBD slots and band autofill target the right day. Omitted for
     * invoice-level rows (legacy, series, or a quote with no linked event).
     */
    eventId: v.optional(v.id("events")),
    /**
     * Artist lines: the `eventArtistNeeds` position this line stands for. A TBD
     * line opens a position; assigning a band books it.
     */
    needId: v.optional(v.id("eventArtistNeeds")),
    /**
     * Artist lines: staff removed this line's position from the event, so saving
     * the invoice must not open it again. The line still bills.
     */
    positionRemoved: v.optional(v.boolean()),
    /**
     * Artist and crew lines: people on the line. With `performanceHours` and
     * `rateUsd` (per person per hour), `quantity` is person-hours (people × hours).
     */
    memberCount: v.optional(v.number()),
    /** Artist and crew lines: hours each person performs or works. */
    performanceHours: v.optional(v.number()),
    /**
     * Crew lines, by where they came from. "event": generated from the linked
     * Run of Show / series template, and rebuilt from it whenever the editor
     * loads. "manual": hours added by hand on a linked quote. "typed": typed
     * into a quote that had no event. The editor keeps manual and typed lines
     * when a quote is linked. Absent on lines saved before sources were
     * recorded, which the editor reads as schedule lines on a linked quote.
     */
    crewSource: v.optional(v.union(v.literal("manual"), v.literal("event"), v.literal("typed"))),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_invoiceId", ["invoiceId"])
    .index("by_invoiceId_and_order", ["invoiceId", "order"])
    .index("by_invoiceId_and_section", ["invoiceId", "section"])
    .index("by_needId", ["needId"]),

  invoiceExports: defineTable({
    invoiceId: v.id("invoices"),
    format: v.union(v.literal("pdf")),
    generatedByUserId: v.string(),
    generatedByName: v.optional(v.string()),
    fileName: v.string(),
    downloadUrl: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_invoiceId", ["invoiceId"])
    .index("by_invoiceId_and_createdAt", ["invoiceId", "createdAt"]),

  /**
   * An event group: dated events that share setup and billing. `recurring`
   * (a weekly/biweekly series, generated from a rule) or `multi_day` (a booking
   * with explicit days that share one invoice). Events point here via
   * `events.seriesId` + `occurrenceIndex` (the day's position in the group).
   */
  eventSeries: defineTable({
    kind: eventGroupKindValue,
    title: v.string(),
    status: v.union(v.literal("active"), v.literal("paused"), v.literal("ended")),
    /** Day 1's start/end: templates are relative to each day's start. */
    anchorStartAt: v.number(),
    anchorEndAt: v.number(),
    /** Recurring groups only. */
    intervalWeeks: v.optional(v.number()),
    occurrenceCount: v.optional(v.number()),
    seriesEndAt: v.optional(v.number()),
    /**
     * Recurring groups only: leave out Arbor closures and Stanford no-class
     * days (`@arbor/format` academic calendar). Skipped weeks leave gaps in
     * `occurrenceIndex`. Unset = generate every week.
     */
    academicSkipMode: v.optional(v.union(v.literal("breaks"), v.literal("breaks_and_finals"))),
    timezone: v.string(),
    requiresShowWindow: v.boolean(),
    venueId: v.optional(v.id("venues")),
    venueName: v.optional(v.string()),
    eventType: v.optional(v.string()),
    teamsInterested: v.optional(v.array(v.string())),
    category: v.optional(v.string()),
    hostGroupId: v.optional(v.id("invoiceGroups")),
    host: v.optional(v.string()),
    /** Co-hosts shown with the primary host; billing stays on the invoice group. */
    additionalHostGroupIds: v.optional(v.array(v.id("invoiceGroups"))),
    expectedTurnout: v.optional(v.number()),
    budgetUsd: v.optional(v.number()),
    occurrenceBandsCostUsd: v.optional(v.number()),
    occurrenceExternalRentalsCostUsd: v.optional(v.number()),
    occurrenceOtherCostUsd: v.optional(v.number()),
    occurrenceBudgetCrewCostUsd: v.optional(v.number()),
    budgetCrewHourlyRateUsd: v.optional(v.number()),
    seriesBandsCostUsd: v.optional(v.number()),
    seriesExternalRentalsCostUsd: v.optional(v.number()),
    seriesOtherCostUsd: v.optional(v.number()),
    dayOfLeadUserId: v.optional(v.string()),
    eventManagerUserId: v.optional(v.string()),
    operationsLeadUserId: v.optional(v.string()),
    rentalFulfillmentMode: v.optional(rentalFulfillmentModeValue),
    notes: v.optional(v.string()),
    blockTemplates: v.optional(
      v.array(
        v.object({
          blockType: eventTimelineBlockTypeValue,
          label: v.string(),
          dayIndex: v.number(),
          offsetMs: v.number(),
          durationMs: v.number(),
          notes: v.optional(v.string()),
        }),
      ),
    ),
    shiftTemplates: v.optional(
      v.array(
        v.object({
          role: v.string(),
          blockTemplateIndex: v.number(),
          offsetMs: v.number(),
          durationMs: v.number(),
          /** Billed hours when they differ from the slot's length (kept from a copied day). */
          hours: v.optional(v.number()),
          estimatedHourlyRateUsd: v.optional(v.number()),
          notes: v.optional(v.string()),
        }),
      ),
    ),
    /** Shape of the bill applied to each occurrence (see `lib/eventSeriesPositions.ts`). */
    positionTemplates: v.optional(v.array(eventSeriesPositionTemplateValue)),
    invoiceId: v.optional(v.id("invoices")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_status", ["status"])
    .index("by_createdAt", ["createdAt"])
    .index("by_invoiceId", ["invoiceId"])
    .index("by_venueId", ["venueId"])
    .index("by_hostGroupId", ["hostGroupId"]),

  events: defineTable({
    title: v.string(),
    status: eventStatusValue,
    visibility: eventVisibilityValue,
    /** Primary invoice. Further invoices for this event live in `eventInvoiceLinks`. */
    invoiceId: v.optional(v.id("invoices")),
    publicToken: v.optional(v.string()),
    seriesId: v.optional(v.id("eventSeries")),
    occurrenceIndex: v.optional(v.number()),
    seriesDetached: v.optional(v.boolean()),
    startAt: v.number(),
    endAt: v.number(),
    timezone: v.string(),
    spansMultipleDays: v.boolean(),
    setupOnly: v.boolean(),
    strikeOnly: v.boolean(),
    requiresShowWindow: v.boolean(),
    venueId: v.optional(v.id("venues")),
    venueName: v.optional(v.string()),
    eventType: v.optional(v.string()),
    teamsInterested: v.optional(v.array(v.string())),
    category: v.optional(v.string()),
    hostGroupId: v.optional(v.id("invoiceGroups")),
    host: v.optional(v.string()),
    /** Co-hosts shown with the primary host; billing stays on the invoice group. */
    additionalHostGroupIds: v.optional(v.array(v.id("invoiceGroups"))),
    expectedTurnout: v.optional(v.number()),
    actualTurnout: v.optional(v.number()),
    cancelReasonCode: v.optional(
      v.union(
        v.literal("client_cancelled"),
        v.literal("weather"),
        v.literal("venue"),
        v.literal("staffing"),
        v.literal("duplicate"),
        v.literal("other"),
      ),
    ),
    cancelReasonNote: v.optional(v.string()),
    budgetUsd: v.optional(v.number()),
    dayOfLeadUserId: v.optional(v.string()),
    eventManagerUserId: v.optional(v.string()),
    /** Owns filling this event's lineup (the Open positions board). */
    operationsLeadUserId: v.optional(v.string()),
    otPremium: v.optional(v.boolean()),
    /**
     * Cart event: gear moves by golf cart, so setup and strike each need
     * someone cart eligible (`@arbor/format` `evaluateCartRequirement`).
     */
    needsCart: v.optional(v.boolean()),
    crewCostBufferPercent: v.optional(v.number()),
    crewCostUsd: v.optional(v.number()),
    /**
     * Revision stamped as SEQUENCE on crew and artist calendar invites (named
     * before artists got invites). Calendar clients only apply a re-sent
     * invite (same UID) as an update when this increases.
     */
    crewInviteSequence: v.optional(v.number()),
    /**
     * Artist cost, derived (never hand-edited): payouts plus booking prices
     * not paid through a payout yet. Kept in step by
     * `lib/bookingPriceSync.ts` `syncEventBandsCost`.
     */
    bandsCostUsd: v.optional(v.number()),
    externalRentalsCostUsd: v.optional(v.number()),
    otherCostUsd: v.optional(v.number()),
    rentalFulfillmentMode: v.optional(rentalFulfillmentModeValue),
    notes: v.optional(v.string()),
    /**
     * The exact client-email summary block the portal last wrote into `notes`,
     * per invoice (`bookingSummary.ts`). A later summary replaces a block only
     * while it still reads exactly this; anything staff changed is left alone.
     * One entry per linked invoice, at most 13.
     */
    emailSummaryBlocks: v.optional(
      v.array(
        v.object({ invoiceId: v.id("invoices"), text: v.string(), generatedAt: v.number() }),
      ),
    ),
    sourceEventRequestId: v.optional(v.id("eventRequests")),

    /** Event add-ons (per-event feature toggles). Open Mic is the first add-on. */
    openMicEnabled: v.optional(v.boolean()),
    /** Runner operational state for the Open Mic add-on. Drives the public
     *  sign-up window (scheduled/live) and runner UI gating. Independent from
     *  the event's own lifecycle status so running the queue never fights the
     *  broader event workflow. */
    openMicStatus: v.optional(
      v.union(
        v.literal("scheduled"),
        v.literal("live"),
        v.literal("completed"),
        v.literal("cancelled"),
      ),
    ),
    /** Free-form crew notes shown on the Open Mic runner and public sign-up. */
    openMicNotes: v.optional(v.string()),
    /**
     * This event is a hash (`lib/hashEvent.ts`). Its `hashDates` row holds the
     * hash-only state, and only Hashing writes its times and status.
     */
    hashingEnabled: v.optional(v.boolean()),

    /** Snake choices behind the generated Wing show file. Unset = one snake. */
    patchPlan: v.optional(patchPlanValue),
    /** This event's own show-file starting point; wins over the venue's. */
    showTemplate: v.optional(showTemplateValue),

    /**
     * Revision stamp for the event's contact list. Contact rows carry their own
     * updatedAt, but deleting the last one leaves no row to read, so brief print
     * freshness folds this in too.
     */
    eventContactsUpdatedAt: v.optional(v.number()),

    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_status", ["status"])
    .index("by_invoiceId", ["invoiceId"])
    .index("by_invoiceId_and_startAt", ["invoiceId", "startAt"])
    .index("by_showTemplateStorageId", ["showTemplate.storageId"])
    .index("by_publicToken", ["publicToken"])
    .index("by_startAt", ["startAt"])
    .index("by_createdAt", ["createdAt"])
    .index("by_seriesId_and_occurrenceIndex", ["seriesId", "occurrenceIndex"])
    /** Whether someone leads any day of a series, however many days it has. */
    .index("by_seriesId_and_eventManagerUserId", ["seriesId", "eventManagerUserId"])
    .index("by_seriesId_and_dayOfLeadUserId", ["seriesId", "dayOfLeadUserId"])
    .index("by_sourceEventRequestId", ["sourceEventRequestId"])
    .index("by_openMicEnabled_and_startAt", ["openMicEnabled", "startAt"])
    .index("by_venueId", ["venueId"])
    .index("by_hostGroupId", ["hostGroupId"])
    .index("by_dayOfLeadUserId", ["dayOfLeadUserId"])
    .index("by_eventManagerUserId", ["eventManagerUserId"])
    /** Global search (⌘K). */
    .searchIndex("search_title", { searchField: "title" }),

  /**
   * Invoices linked to an event besides `events.invoiceId`. The primary still
   * drives status, the pull list, the host, and payment reminders. These rows
   * are the other bills (deposit + balance, a second host, and so on).
   */
  eventInvoiceLinks: defineTable({
    eventId: v.id("events"),
    invoiceId: v.id("invoices"),
    createdAt: v.number(),
  })
    .index("by_eventId", ["eventId"])
    .index("by_invoiceId", ["invoiceId"])
    .index("by_eventId_and_invoiceId", ["eventId", "invoiceId"]),

  userCompensationRates: defineTable({
    userId: v.string(),
    /** Missing/legacy ⇒ treat as custom (use hourlyRateUsd). */
    rateMode: v.optional(userCompensationRateModeValue),
    hourlyRateUsd: v.number(),
    updatedByUserId: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_userId", ["userId"])
    .index("by_updatedAt", ["updatedAt"]),

  userAdminProfiles: defineTable({
    userId: v.string(),
    title: v.optional(v.string()),
    phone: v.optional(v.string()),
    avatarStorageId: v.optional(v.id("_storage")),
    /** @deprecated Use `status`. Retained only until the backfill migration runs. */
    active: v.optional(v.boolean()),
    /** Portal lifecycle. Optional while the `active` → `status` migration lands. */
    status: v.optional(userStatusValue),
    /**
     * Short @handle for comment mentions (lowercase letters, digits, underscore).
     * Unique when set; omit/undefined when unset.
     */
    username: v.optional(v.string()),
    /** Free-text pronouns (e.g. she/her). */
    pronouns: v.optional(v.string()),
    /** Graduation year (e.g. 2027). */
    gradYear: v.optional(v.number()),
    /** Stanford student position (grad/undergrad), mirrors crew applications. */
    stanfordPosition: v.optional(stanfordPositionValue),
    /** @deprecated Use verticals + disciplines. Kept for migration reads. */
    teams: v.optional(v.array(userTeamValue)),
    verticals: v.optional(v.array(userVerticalValue)),
    disciplines: v.optional(v.array(userDisciplineValue)),
    /** When true, user appears on the public /crew page (opt-in). */
    showOnPublicCrewPage: v.optional(v.boolean()),
    /** Admin-written blurb shown on the public /crew page. */
    publicCrewDescription: v.optional(v.string()),
    /**
     * Participation flags (Arbor staff). Missing/legacy ⇒ crew defaults:
     * onboarding + timecards + assignable. Advisor invites set these false.
     */
    requiresOnboarding: v.optional(v.boolean()),
    includeInTimecards: v.optional(v.boolean()),
    assignableAsCrew: v.optional(v.boolean()),
    /** Staff-set: may drive the golf cart to move gear. Missing ⇒ false. */
    cartEligible: v.optional(v.boolean()),
    /**
     * Usual evenings (standing availability) per weekday: usually free,
     * sometimes, rarely. Asked once for Thu/Fri/Sat; people may add others.
     */
    usualEvenings: v.optional(usualEveningsValue),
    /** When the person last confirmed `usualEvenings`. Unset ⇒ still to ask. */
    usualEveningsSetAt: v.optional(v.number()),
    /** Email templates this user opted out of (keys from `email/constants.ts`). */
    emailOptOuts: v.optional(v.array(v.string())),
    /** Templates this user muted in the notification center (no row, so no push either). */
    inAppOptOuts: v.optional(v.array(v.string())),
    /** Templates this user still sees in the notification center but not as push. */
    pushOptOuts: v.optional(v.array(v.string())),
    calendarInviteEmail: v.optional(v.string()),
    /** Missing/legacy ⇒ stanford payroll. */
    payrollMethod: v.optional(payrollMethodValue),
    defaultOrganizationId: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_userId", ["userId"])
    .index("by_defaultOrganizationId", ["defaultOrganizationId"])
    .index("by_username", ["username"])
    .index("by_status", ["status"]),

  userOrganizationMemberships: defineTable({
    userId: v.string(),
    organizationId: v.string(),
    role: v.string(),
    /** Free-text role in the band (e.g. Guitarist, Manager) — not org access. */
    bandRole: v.optional(v.string()),
    active: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_userId", ["userId"])
    .index("by_organizationId", ["organizationId"])
    .index("by_userId_and_organizationId", ["userId", "organizationId"]),

  organizationProfiles: defineTable({
    organizationId: v.string(),
    organizationType: organizationTypeValue,
    displayName: v.optional(v.string()),
    bio: v.optional(v.string()),
    performerHourlyRateUsd: v.optional(v.number()),
    designatedPayeeUserId: v.optional(v.string()),
    designatedPayeeName: v.optional(v.string()),
    designatedPayeeEmail: v.optional(v.string()),
    designatedPayeeMailingAddress: v.optional(v.string()),
    designatedPayeePayoutMethod: v.optional(
      v.union(v.literal("pickup"), v.literal("delivery")),
    ),
    publicWebsiteUrl: v.optional(v.string()),
    publicInstagramUrl: v.optional(v.string()),
    publicYoutubeUrl: v.optional(v.string()),
    publicSpotifyUrl: v.optional(v.string()),
    /** Flexible artist links (label/url/icon). Supersedes the fixed public*Url fields. */
    artistLinks: v.optional(v.array(marketingDesignLinkValue)),
    publicListing: v.optional(v.boolean()),
    publicSlug: v.optional(v.string()),
    publicHeroImageUrl: v.optional(v.string()),
    updatedAt: v.number(),

    //expanding orgs to include the additional fields for bands and djs
    orgCreationTime: v.optional(v.number()),
    techRiderURL: v.optional(v.string()),
    numShowsRan: v.optional(v.number()),
    demoURL: v.optional(v.string()),
    genres: v.optional(v.array(v.string())),
    /** @deprecated Migrated into `organizationType`; kept for the backfill, drop later. */
    artistType: v.optional(v.string()),
    mainContactName: v.optional(v.string()),
    mainContactEmail: v.optional(v.string()),
    mainContactPhone: v.optional(v.string()),
    status: v.optional(v.string()), //e.g. active, disbanded, inactive, unknown
    bandMembers: v.optional(v.array(v.string())), //members of the band but arent necessarily users on the website.  
    oneLiner: v.optional(v.string()), //short description of the band/dj for public listing page

  })
    .index("by_organizationId", ["organizationId"])
    .index("by_organizationType", ["organizationType"])
    .index("by_publicSlug", ["publicSlug"])
    //to allow searching for orgs by display name (mainly for band/dj search)
    .index("by_displayName", ["displayName"]),

  userActiveOrganizations: defineTable({
    userId: v.string(),
    organizationId: v.string(),
    updatedAt: v.number(),
  })
    .index("by_userId", ["userId"])
    .index("by_organizationId", ["organizationId"]),

  /** Crew (arbor_internal) onboarding checklist — one row per user. */
  userOnboarding: defineTable({
    userId: v.string(),
    flow: v.literal("crew"),
    status: v.union(
      v.literal("not_started"),
      v.literal("in_progress"),
      v.literal("completed"),
      v.literal("waived"),
    ),
    profileCompletedAt: v.optional(v.number()),
    whatsappAcknowledgedAt: v.optional(v.number()),
    instagramAcknowledgedAt: v.optional(v.number()),
    hasFederalWorkStudy: v.optional(v.union(v.boolean(), v.null())),
    fwsAcknowledgedAt: v.optional(v.number()),
    narcanCompletedAt: v.optional(v.number()),
    soberMonitorCompletedAt: v.optional(v.number()),
    emergencySopsAcknowledgedAt: v.optional(v.number()),
    crewExpectationsAcknowledgedAt: v.optional(v.number()),
    liftingCompletedAt: v.optional(v.number()),
    hasValidDriversLicense: v.optional(v.boolean()),
    cartTrainingCompletedAt: v.optional(v.number()),
    /** OSE hiring details. */
    studentId: v.optional(v.string()),
    employmentStartDate: v.optional(v.number()),
    hasOtherCampusEmployment: v.optional(v.boolean()),
    otherCampusEmploymentHours: v.optional(v.number()),
    /** HR: I-9 appointment scheduled by the first day of employment. */
    i9AcknowledgedAt: v.optional(v.number()),
    timecardAcknowledgedAt: v.optional(v.number()),
    /** External payroll: W9 + biweekly invoice instructions acknowledged. */
    contractorPayAcknowledgedAt: v.optional(v.number()),
    agreedToOnboardingDocAt: v.optional(v.number()),
    signatureLegalName: v.optional(v.string()),
    signatureUserAgent: v.optional(v.string()),
    completedAt: v.optional(v.number()),
    waivedAt: v.optional(v.number()),
    waivedByUserId: v.optional(v.string()),
    lastReminderSentAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_userId", ["userId"])
    .index("by_status", ["status"]),

  /** Band/DJ org onboarding checklist — one row per organization. */
  organizationOnboarding: defineTable({
    organizationId: v.string(),
    status: v.union(
      v.literal("not_started"),
      v.literal("in_progress"),
      v.literal("completed"),
      v.literal("waived"),
    ),
    identityCompletedAt: v.optional(v.number()),
    heroCompletedAt: v.optional(v.number()),
    socialsCompletedAt: v.optional(v.number()),
    ratesPayeeCompletedAt: v.optional(v.number()),
    membersCompletedAt: v.optional(v.number()),
    paymentExplainedAt: v.optional(v.number()),
    soloAcknowledgedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    waivedAt: v.optional(v.number()),
    waivedByUserId: v.optional(v.string()),
    lastReminderSentAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_organizationId", ["organizationId"]).index("by_status", ["status"]),

  /**
   * Band-authored technical riders: stage plot, input list, monitor mixes and
   * backline. One band can keep several (e.g. "Full band" vs "Acoustic duo");
   * `isDefault` marks the one show-file generation should assume.
   */
  bandRiders: defineTable({
    organizationId: v.string(),
    name: v.string(),
    status: riderStatusValue,
    isDefault: v.boolean(),
    ...riderContentFields,
    createdByUserId: v.string(),
    updatedByUserId: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_organizationId", ["organizationId"])
    .index("by_organizationId_and_isDefault", ["organizationId", "isDefault"]),

  dashboardPreferences: defineTable({
    userId: v.string(),
    dashboardKey: dashboardKeyValue,
    widgetOrder: v.array(v.string()),
    hiddenWidgetIds: v.array(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_userId", ["userId"])
    .index("by_userId_and_dashboardKey", ["userId", "dashboardKey"]),

  eventScheduleBlocks: defineTable({
    eventId: v.id("events"),
    blockType: eventTimelineBlockTypeValue,
    label: v.string(),
    dayIndex: v.number(),
    startsAt: v.number(),
    endsAt: v.number(),
    notes: v.optional(v.string()),
    /**
     * The act a `soundcheck` / `set` block belongs to: a platform act, or a
     * lineup position filled by an outside act. At most one is set. These
     * blocks mirror the act's lineup times (see `lib/runOfShow.ts`).
     */
    participationId: v.optional(v.id("eventBandParticipations")),
    needId: v.optional(v.id("eventArtistNeeds")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_eventId", ["eventId"])
    .index("by_eventId_and_startsAt", ["eventId", "startsAt"])
    .index("by_participationId", ["participationId"])
    .index("by_needId", ["needId"]),

  eventExpenseReports: defineTable({
    eventId: v.id("events"),
    title: v.string(),
    status: eventExpenseStatusValue,
    totalHours: v.optional(v.number()),
    totalAmountUsd: v.optional(v.number()),
    notes: v.optional(v.string()),
    submittedAt: v.optional(v.number()),
    approvedAt: v.optional(v.number()),
    paidAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_eventId", ["eventId"])
    .index("by_status", ["status"])
    .index("by_eventId_and_status", ["eventId", "status"]),

  eventCrewShifts: defineTable({
    eventId: v.id("events"),
    scheduleBlockId: v.optional(v.id("eventScheduleBlocks")),
    expenseReportId: v.optional(v.id("eventExpenseReports")),
    role: v.string(),
    personName: v.optional(v.string()),
    userId: v.optional(v.string()),
    /** Trainee shifts link to a crew application instead of a portal user. */
    crewApplicationId: v.optional(v.id("crewApplications")),
    callTime: v.optional(v.number()),
    startsAt: v.number(),
    endsAt: v.number(),
    hours: v.number(),
    /** When true, shift times stay custom and are not force-synced from the linked block. */
    timesOverridden: v.optional(v.boolean()),
    /** A hash moved under this booking, and the person hasn't said they can still make it. */
    needsConfirmation: v.optional(v.boolean()),
    estimatedHourlyRateUsd: v.optional(v.number()),
    postedToExpense: v.boolean(),
    notes: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_eventId", ["eventId"])
    .index("by_eventId_and_startsAt", ["eventId", "startsAt"])
    .index("by_scheduleBlockId", ["scheduleBlockId"])
    .index("by_expenseReportId", ["expenseReportId"])
    .index("by_userId_and_startsAt", ["userId", "startsAt"])
    .index("by_crewApplicationId", ["crewApplicationId"]),

  eventCrewMediaStatus: defineTable({
    eventId: v.id("events"),
    userId: v.string(),
    status: v.union(v.literal("uploaded"), v.literal("no_media")),
    resolvedAt: v.number(),
  })
    .index("by_userId", ["userId"])
    .index("by_eventId", ["eventId"])
    .index("by_eventId_and_userId", ["eventId", "userId"]),

  eventCrewAvailabilityResponses: defineTable({
    eventId: v.id("events"),
    userId: v.string(),
    responseStatus: crewAvailabilityResponseStatusValue,
    partialWindows: v.optional(v.array(crewAvailabilityPartialWindowValue)),
    busyWindows: v.optional(v.array(crewAvailabilityBusyWindowValue)),
    notes: v.optional(v.string()),
    /**
     * The event's crew sections (`id:start:end`) when the response was given.
     * A mismatch later means the schedule changed after they answered.
     */
    scheduleFingerprint: v.optional(v.string()),
    respondedAt: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_eventId", ["eventId"])
    .index("by_userId", ["userId"])
    .index("by_eventId_and_userId", ["eventId", "userId"])
    .index("by_eventId_and_responseStatus", ["eventId", "responseStatus"]),

  /**
   * Crew availability as physical time on the person, one row per night
   * (Pacific `YYYY-MM-DD`; past-midnight shows stay on the night they start).
   * Every event that night reads the same answer through its windows
   * (`lib/crewNights.ts`). Replaces `eventCrewAvailabilityResponses`, whose
   * upcoming rows were converted (`migrations.convertAvailabilityToNights`).
   */
  crewAvailabilityNights: defineTable({
    userId: v.string(),
    nightKey: v.string(),
    status: nightStatusValue,
    /** `free`: the night span when answered. `partial`: the free parts. Else empty. */
    windows: v.array(timeWindowValue),
    /** `partial` picked as "Early setup only". */
    earlySetupOnly: v.optional(v.boolean()),
    notes: v.optional(v.string()),
    source: v.optional(nightSourceValue),
    respondedAt: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_userId_and_nightKey", ["userId", "nightKey"])
    .index("by_nightKey", ["nightKey"]),

  /**
   * Event-level contacts that are not staff and not host-org billing people
   * (e.g. venue A/V, stage manager, vendor). Shown in the event editor and
   * printed on the event brief alongside inherited venue/invoice/band contacts.
   */
  eventContacts: defineTable({
    eventId: v.id("events"),
    name: v.string(),
    position: v.optional(v.string()),
    email: v.optional(v.string()),
    phone: v.optional(v.string()),
    sortOrder: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_eventId", ["eventId"])
    .index("by_eventId_and_sortOrder", ["eventId", "sortOrder"]),

  eventArtifacts: defineTable({
    eventId: v.id("events"),
    artifactType: eventArtifactTypeValue,
    title: v.string(),
    markdown: v.optional(v.string()),
    linkUrl: v.optional(v.string()),
    storageFileId: v.optional(v.id("_storage")),
    /** Set when copied from a client email: the attachment's position in that message's `attachments`. */
    sourceEmailAttachment: v.optional(
      v.object({ messageId: v.id("emailMessages"), index: v.number() }),
    ),
    version: v.number(),
    active: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_eventId", ["eventId"])
    .index("by_eventId_and_artifactType", ["eventId", "artifactType"])
    .index("by_sourceEmailMessage_and_eventId_and_index", [
      "sourceEmailAttachment.messageId",
      "eventId",
      "sourceEmailAttachment.index",
    ]),

  immichAlbumLinks: defineTable({
    entityType: immichAlbumEntityTypeValue,
    entityId: v.string(),
    immichAlbumId: v.string(),
    albumName: v.string(),
    sharedLinkId: v.optional(v.string()),
    sharedLinkKey: v.optional(v.string()),
    shareUrl: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_entityType_and_entityId", ["entityType", "entityId"]),

  immichAssetRecords: defineTable({
    albumLinkId: v.id("immichAlbumLinks"),
    immichAssetId: v.string(),
    originalFileName: v.string(),
    type: immichAssetTypeValue,
    createdAt: v.number(),
  })
    .index("by_albumLinkId", ["albumLinkId"])
    .index("by_immichAssetId", ["immichAssetId"])
    // An asset is mirrored into every album it belongs to (e.g. an event album
    // and each linked artist album), so uniqueness is per album, not global.
    .index("by_albumLinkId_and_immichAssetId", ["albumLinkId", "immichAssetId"]),

  eventBandParticipations: defineTable({
    eventId: v.id("events"),
    organizationId: v.string(),
    role: eventBandParticipationRoleValue,
    /**
     * The `eventArtistNeeds` slot this act fills, when it was booked against one.
     * Unset for acts added straight to the lineup (e.g. imported from an invoice).
     */
    needId: v.optional(v.id("eventArtistNeeds")),
    /**
     * Lineup windows. Mirrored into `soundcheck` / `set` schedule blocks by
     * `lib/runOfShow.ts`; the blocks become the source of truth in a later step.
     */
    setStartsAt: v.optional(v.number()),
    setEndsAt: v.optional(v.number()),
    soundcheckStartsAt: v.optional(v.number()),
    soundcheckEndsAt: v.optional(v.number()),
    /**
     * The rider the act picked for this show. Unset means "my default rider";
     * `loadEventRiders` falls back to it when this one is gone.
     */
    riderId: v.optional(v.id("bandRiders")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_eventId", ["eventId"])
    .index("by_organizationId", ["organizationId"])
    .index("by_eventId_and_organizationId", ["eventId", "organizationId"])
    .index("by_needId", ["needId"]),

  /**
   * "Artist Needed" — one open slot on an event's bill (e.g. "two bands and a
   * DJ" is three rows). `status` only stores the staff-driven open/inquiring
   * states; "booked" is derived from an `eventBandParticipations` row pointing
   * at the slot (see `lib/eventArtistNeeds.ts`).
   */
  eventArtistNeeds: defineTable({
    eventId: v.id("events"),
    /** Bill order; staff drag cards to set it. */
    sortOrder: v.optional(v.number()),
    /**
     * Set when this position came from its series' template, so re-applying the
     * template updates it instead of duplicating it (see `lib/eventSeriesPositions.ts`).
     */
    templateKey: v.optional(v.string()),
    /** Optional slot name, e.g. "Headliner", "Opener", "Late set". */
    label: v.optional(v.string()),
    /** Kinds of act the position is looking for; empty means no preference. */
    artistTypes: v.optional(v.array(artistNeedActTypeValue)),
    /** @deprecated Single-type predecessor of `artistTypes`; read via `artistTypesOf`, drop after the backfill. */
    artistType: v.optional(artistNeedTypeValue),
    genres: v.optional(v.string()),
    status: v.union(v.literal("open"), v.literal("inquiring")),
    /**
     * Set when the position is filled by an act that is not on the platform.
     * Their run-of-show lives on the slot, since there is no participation.
     */
    externalArtistName: v.optional(v.string()),
    setStartsAt: v.optional(v.number()),
    setEndsAt: v.optional(v.number()),
    soundcheckStartsAt: v.optional(v.number()),
    soundcheckEndsAt: v.optional(v.number()),
    /**
     * What the act in this position costs: the single source for the quote's
     * artist line (billed) and the act's payout (paid). An open position may
     * carry one when a quote prices it. See `lib/bookingPrice.ts`.
     */
    price: v.optional(bookingPriceValue),
    createdByUserId: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_eventId", ["eventId"])
    .index("by_status", ["status"]),

  /** Artist interest in an `eventArtistNeeds` row; staff review these. */
  eventArtistInquiries: defineTable({
    needId: v.id("eventArtistNeeds"),
    eventId: v.id("events"),
    organizationId: v.string(),
    message: v.optional(v.string()),
    status: v.union(v.literal("submitted"), v.literal("dismissed"), v.literal("accepted")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_needId", ["needId"])
    .index("by_eventId", ["eventId"])
    .index("by_organizationId", ["organizationId"])
    .index("by_organizationId_and_needId", ["organizationId", "needId"]),

  /**
   * Staff outreach for an event's open positions: an act ops asked to play the
   * date, and what they said. Event-level, since an act free that night can
   * fill any open slot; `needId` optionally tags the slot it's meant for.
   * Unlike `eventArtistInquiries` (the artist asks us), staff drive these.
   * Either a portal artist (`organizationId`) or an act not on the portal
   * (`externalName`). "Booked" is derived from the lineup, never stored.
   */
  eventArtistOutreach: defineTable({
    eventId: v.id("events"),
    needId: v.optional(v.id("eventArtistNeeds")),
    organizationId: v.optional(v.string()),
    externalName: v.optional(v.string()),
    status: v.union(v.literal("asked"), v.literal("available"), v.literal("unavailable")),
    note: v.optional(v.string()),
    askedAt: v.number(),
    askedByUserId: v.string(),
    respondedAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_eventId", ["eventId"])
    .index("by_needId", ["needId"]),

  eventRentalFulfillments: defineTable({
    eventId: v.id("events"),
    direction: rentalFulfillmentDirectionValue,
    status: rentalFulfillmentStatusValue,
    startedAt: v.number(),
    completedAt: v.optional(v.number()),
    completedByUserId: v.optional(v.string()),
  })
    .index("by_eventId", ["eventId"])
    .index("by_eventId_and_direction", ["eventId", "direction"]),

  eventRentalUnits: defineTable({
    eventId: v.id("events"),
    fulfillmentId: v.id("eventRentalFulfillments"),
    pullListItemId: v.optional(v.id("eventPullListItems")),
    inventoryItemId: v.optional(v.id("inventoryItems")),
    assetId: v.optional(v.string()),
    typeId: v.optional(v.id("inventoryTypes")),
    label: v.string(),
    outboundStatus: rentalOutboundStatusValue,
    returnStatus: v.optional(rentalReturnStatusValue),
    damageReportId: v.optional(v.id("damageReports")),
    /** Set on a unit scanned onto an already-completed delivery. Absent means it went out with the delivery. */
    addedAfterCompletion: v.optional(v.boolean()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_eventId", ["eventId"])
    .index("by_fulfillmentId", ["fulfillmentId"])
    .index("by_inventoryItemId", ["inventoryItemId"])
    .index("by_assetId", ["assetId"])
    .index("by_outboundStatus_and_returnStatus", ["outboundStatus", "returnStatus"]),

  damageReports: defineTable({
    inventoryItemId: v.id("inventoryItems"),
    /** Snapshot of the item's tag at report time; absent for serial-only assets. */
    assetId: v.optional(v.string()),
    typeId: v.optional(v.id("inventoryTypes")),
    eventId: v.optional(v.id("events")),
    /**
     * Shared by every row one `damageReports.create` call inserts, so scoped
     * sibling assets share one comment thread. Absent on rows predating it.
     */
    batchId: v.optional(v.string()),
    scope: damageReportScopeValue,
    scopedItemIds: v.array(v.id("inventoryItems")),
    operability: damageReportOperabilityValue,
    severity: v.number(),
    notes: v.optional(v.string()),
    photoR2Key: v.optional(v.string()),
    status: damageReportStatusValue,
    reportedByUserId: v.string(),
    reportedAt: v.number(),
    updatedAt: v.number(),
    resolvedAt: v.optional(v.number()),
  })
    .index("by_status", ["status"])
    .index("by_status_and_reportedAt", ["status", "reportedAt"])
    .index("by_eventId", ["eventId"])
    .index("by_batchId", ["batchId"])
    .index("by_inventoryItemId", ["inventoryItemId"]),

  pendingUserInvites: defineTable({
    invitationId: v.string(),
    token: v.string(),
    email: v.string(),
    organizationId: v.string(),
    role: v.string(),
    /** Free-text role in the band (e.g. Guitarist) — band orgs only. */
    bandRole: v.optional(v.string()),
    /** @deprecated Use verticals + disciplines on invite acceptance. */
    teams: v.optional(v.array(v.string())),
    verticals: v.optional(v.array(v.string())),
    disciplines: v.optional(v.array(v.string())),
    /** Arbor Live crew invites: compensation + payroll applied on accept. */
    rateMode: v.optional(userCompensationRateModeValue),
    customHourlyRateUsd: v.optional(v.number()),
    payrollMethod: v.optional(payrollMethodValue),
    /** Arbor Live invite preset — `advisor` skips pay/rate and sets participation flags. */
    inviteKind: v.optional(v.union(v.literal("crew"), v.literal("advisor"))),
    requiresOnboarding: v.optional(v.boolean()),
    includeInTimecards: v.optional(v.boolean()),
    assignableAsCrew: v.optional(v.boolean()),
    showOnPublicCrewPage: v.optional(v.boolean()),
    /** Arbor Live crew invites converted from a crew application, when present. */
    gradYear: v.optional(v.number()),
    stanfordPosition: v.optional(stanfordPositionValue),
    expiresAt: v.number(),
    createdAt: v.number(),
  })
    .index("by_token", ["token"])
    .index("by_invitationId", ["invitationId"])
    .index("by_createdAt", ["createdAt"]),

  /**
   * Manual Notion onboarding checklist for Arbor Live crew invites. Separate
   * from `pendingUserInvites` because that row is deleted on accept, and admins
   * tick these after the person has joined. Row existence is the rule for "this
   * invite has a checklist"; fields hold the completed-at timestamp.
   */
  inviteNotionChecklists: defineTable({
    invitationId: v.string(),
    inviteToNotion: v.optional(v.number()),
    addToCrewGroup: v.optional(v.number()),
  }).index("by_invitationId", ["invitationId"]),

  emailNotifications: defineTable({
    template: emailTemplateValue,
    status: v.union(v.literal("queued"), v.literal("sent"), v.literal("failed")),
    to: v.string(),
    cc: v.optional(v.array(v.string())),
    replyTo: v.optional(v.array(v.string())),
    subject: v.string(),
    /**
     * Set on client booking emails (`lib/bookingEmail.ts`): sent from `from`
     * with the thread's headers and recorded as an outbound message on it.
     */
    booking: v.optional(
      v.object({
        threadId: v.id("emailThreads"),
        /** Full From header: `"<Manager> at Arbor Live" <bookings@arbor.st>`. */
        from: v.string(),
      }),
    ),
    eventId: v.optional(v.id("events")),
    idempotencyKey: v.string(),
    /** Stable key for coalescing rapid schedule/crew updates into one send. */
    debounceKey: v.optional(v.string()),
    sendGeneration: v.optional(v.number()),
    readyAt: v.optional(v.number()),
    payload: v.any(),
    resendId: v.optional(v.string()),
    error: v.optional(v.string()),
    createdAt: v.number(),
    sentAt: v.optional(v.number()),
  })
    .index("by_status", ["status"])
    .index("by_idempotencyKey", ["idempotencyKey"])
    .index("by_eventId", ["eventId"])
    .index("by_debounceKey_and_status", ["debounceKey", "status"])
    .index("by_booking_threadId_and_status", ["booking.threadId", "status"]),

  /**
   * In-app notification center. One row per recipient account, mirrored from
   * the email queue (`lib/inAppNotifications.ts`). Debounced emails start
   * `pending` and only show once their debounce window closes.
   */
  notifications: defineTable({
    userId: v.string(),
    /** Email template it mirrors, or `app_install` for the Home Screen nudge. */
    template: notificationTemplateValue,
    status: v.union(v.literal("pending"), v.literal("delivered")),
    title: v.string(),
    body: v.optional(v.string()),
    /** Same-origin path + query (e.g. `/dashboard/events/<id>`); visiting it marks the row read. */
    path: v.optional(v.string()),
    eventId: v.optional(v.id("events")),
    /** Email debounce key, else its idempotency key: one row per key per user. */
    dedupeKey: v.string(),
    /** Idempotency key of the email this row mirrors, to skip replays. */
    sourceKey: v.string(),
    generation: v.number(),
    createdAt: v.number(),
    readAt: v.optional(v.number()),
  })
    .index("by_userId_and_status_and_createdAt", ["userId", "status", "createdAt"])
    .index("by_userId_and_status_and_readAt", ["userId", "status", "readAt"])
    .index("by_userId_and_dedupeKey", ["userId", "dedupeKey"])
    .index("by_dedupeKey", ["dedupeKey"])
    .index("by_createdAt", ["createdAt"]),

  /**
   * One conversation per booking: the request, its invoice and its events share
   * a thread (`lib/emailThreads.ts` resolves the links). Ids are filled in as
   * they become known; a stored invoice or event is replaced only once deleted.
   */
  emailThreads: defineTable({
    requestId: v.optional(v.id("eventRequests")),
    invoiceId: v.optional(v.id("invoices")),
    eventId: v.optional(v.id("events")),
    /**
     * The booking subject without `Re: `, set by the first booking email we
     * queue. Every later email is `Re: ` plus this, so renaming the event never
     * splits the conversation.
     */
    subject: v.optional(v.string()),
    lastMessageAt: v.number(),
    messageCount: v.number(),
    createdAt: v.number(),
    /**
     * Set while this thread's rows move into another booking thread
     * (`lib/emailThreadMerge.ts`); the thread is deleted once it is empty.
     */
    mergingIntoId: v.optional(v.id("emailThreads")),
    /**
     * When client mail dated before the thread's newest email was last stored
     * (a fetch that had to be retried). It is new to anyone who opened the
     * thread before then, though it isn't the newest message.
     */
    lateInboundAt: v.optional(v.number()),
  })
    .index("by_requestId", ["requestId"])
    .index("by_invoiceId", ["invoiceId"])
    .index("by_eventId", ["eventId"])
    .index("by_lastMessageAt", ["lastMessageAt"])
    .index("by_mergingIntoId", ["mergingIntoId"]),

  /** When each staff member last opened a booking thread, for the inbox's unread dots. */
  emailThreadReads: defineTable({
    userId: v.string(),
    threadId: v.id("emailThreads"),
    readAt: v.number(),
    /** They chose "Mark unread": it stays unread for them until they open it again. */
    markedUnread: v.optional(v.boolean()),
  })
    .index("by_userId_and_threadId", ["userId", "threadId"])
    .index("by_threadId", ["threadId"]),

  /** Mail received on the inbound domain (Resend Receiving), see docs/resend-email.md. */
  emailMessages: defineTable({
    /** Unset = unmatched: arbor.st mail that names no booking and replies to none. */
    threadId: v.optional(v.id("emailThreads")),
    direction: v.union(v.literal("inbound"), v.literal("outbound")),
    resendEmailId: v.string(),
    /** RFC 5322 Message-ID, normalized without the angle brackets. */
    messageId: v.optional(v.string()),
    inReplyTo: v.optional(v.string()),
    references: v.array(v.string()),
    fromEmail: v.string(),
    fromName: v.optional(v.string()),
    to: v.array(v.string()),
    cc: v.array(v.string()),
    subject: v.string(),
    /** Reply text with the quoted history stripped. */
    bodyText: v.string(),
    fullText: v.optional(v.string()),
    /** Metadata only; staff copy a file into the event's files on demand. */
    attachments: v.array(
      v.object({
        filename: v.string(),
        contentType: v.optional(v.string()),
        size: v.optional(v.number()),
        /** Resend's attachment id; rows stored before it was kept lack it. */
        resendAttachmentId: v.optional(v.string()),
      }),
    ),
    /**
     * `manual`: staff filed it on a booking from the inbox. `sender`: it named
     * no booking, but its sender booked under that address and has exactly one
     * live booking (`lib/emailSenderMatch.ts`).
     */
    matchedBy: v.optional(
      v.union(v.literal("address"), v.literal("header"), v.literal("manual"), v.literal("sender")),
    ),
    receivedAt: v.number(),
    /** Unmatched mail staff set aside as not about any booking (spam, newsletters). */
    dismissedAt: v.optional(v.number()),
    /** When staff last filed or moved it onto its thread: it is new there from then on. */
    filedAt: v.optional(v.number()),
    /** Set when staff turned this client message into the quote change request. */
    changeRequestedAt: v.optional(v.number()),
    changeRequestedByUserId: v.optional(v.string()),
  })
    .index("by_threadId_and_receivedAt", ["threadId", "receivedAt"])
    .index("by_threadId_and_dismissedAt_and_receivedAt", ["threadId", "dismissedAt", "receivedAt"])
    .index("by_resendEmailId", ["resendEmailId"])
    .index("by_messageId", ["messageId"]),

  /** Web Push endpoints, one per browser/device the user turned push on for. */
  pushSubscriptions: defineTable({
    userId: v.string(),
    endpoint: v.string(),
    p256dh: v.string(),
    auth: v.string(),
    userAgent: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_userId", ["userId"])
    .index("by_endpoint", ["endpoint"]),

  /** Set the first time a user opens the portal from their Home Screen. */
  appInstalls: defineTable({
    userId: v.string(),
    firstStandaloneAt: v.number(),
  }).index("by_userId", ["userId"]),


  eventRequests: defineTable({
    status: v.union(
      v.literal("submitted"),
      v.literal("action_required"),
      v.literal("pending_client"),
      v.literal("converted"),
      v.literal("declined"),
      /** @deprecated Migrated to action_required; kept for widen→migrate→narrow. */
      v.literal("in_review"),
    ),
    requestNumber: v.optional(v.string()),
    publicToken: v.optional(v.string()),
    firstName: v.string(),
    lastName: v.string(),
    email: v.string(),
    phone: v.string(),
    organization: v.optional(v.string()),
    sponsorType: v.string(),
    invoiceContactId: v.optional(v.id("invoiceContacts")),
    invoiceGroupId: v.optional(v.id("invoiceGroups")),
    requestContext: v.optional(v.string()),
    venueId: v.optional(v.id("venues")),
    venueName: v.optional(v.string()),
    venueAddress: v.optional(v.string()),
    eventDateText: v.string(),
    eventStartTimeText: v.string(),
    eventEndTimeText: v.string(),
    earliestSetupText: v.string(),
    eventStartAtMs: v.optional(v.number()),
    eventEndAtMs: v.optional(v.number()),
    setupAtMs: v.optional(v.number()),
    flexibleSetupTime: v.optional(v.boolean()),
    endsNextDay: v.optional(v.boolean()),
    additionalShowDates: v.optional(v.array(v.string())),
    eventScheduleText: v.optional(v.string()),
    showSlots: v.optional(
      v.array(
        v.object({
          date: v.string(),
          startTime: v.string(),
          endTime: v.string(),
          startAtMs: v.number(),
          endAtMs: v.number(),
          endsNextDay: v.boolean(),
        }),
      ),
    ),
    eventName: v.optional(v.string()),
    eventCategory: v.string(),
    crewOrRental: v.optional(v.string()),
    servicesNeeded: v.array(v.string()),
    productionTier: v.optional(v.string()),
    eventDescription: v.optional(v.string()),
    expectedTurnout: v.number(),
    existingEquipment: v.optional(v.string()),
    lightingPreference: v.optional(v.string()),
    additionalNotes: v.optional(v.string()),
    convertedEventId: v.optional(v.id("events")),
    convertedEventIds: v.optional(v.array(v.id("events"))),
    linkedInvoiceId: v.optional(v.id("invoices")),
    reviewedByUserId: v.optional(v.string()),
    staffNotes: v.optional(v.string()),
    reviewedAt: v.optional(v.number()),
    convertedAt: v.optional(v.number()),
    declinedAt: v.optional(v.number()),
    declineReasonCode: v.optional(
      v.union(
        v.literal("capacity"),
        v.literal("scope_mismatch"),
        v.literal("budget"),
        v.literal("lead_time"),
        v.literal("duplicate"),
        v.literal("client_withdrew"),
        v.literal("other"),
      ),
    ),
    declineReasonNote: v.optional(v.string()),
    /** Optional message staff chose to send the client with the decline. The only decline text the client sees. */
    declineClientMessage: v.optional(v.string()),
    /** Staff assignee (round-robin or manual). */
    assigneeUserId: v.optional(v.string()),
    submittedAt: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_status_and_submittedAt", ["status", "submittedAt"])
    .index("by_email", ["email"])
    .index("by_publicToken", ["publicToken"])
    .index("by_requestNumber", ["requestNumber"])
    .index("by_linkedInvoiceId", ["linkedInvoiceId"])
    .index("by_venueId", ["venueId"])
    .index("by_invoiceGroupId", ["invoiceGroupId"]),

  bookingRequestSettings: defineTable({
    key: v.string(),
    /** Arbor Live user ids in the booking-request round-robin pool. */
    roundRobinUserIds: v.array(v.string()),
    /** Index into roundRobinUserIds for the next assignment. */
    roundRobinCursorIndex: v.number(),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),

  /**
   * @deprecated Superseded by `comments` with `subjectType: "event"`. Rows are
   * copied over by `migrations:migrateEventCommentsToComments`; the table is
   * dropped once that has run in production.
   */
  eventComments: defineTable({
    eventId: v.id("events"),
    authorUserId: v.string(),
    body: v.string(),
    mentionedUserIds: v.array(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_eventId", ["eventId"]),

  /**
   * Internal discussion threads with @mentions, keyed by an arbitrary subject.
   *
   * `subjectId` is a plain string rather than a union of id types so a new
   * surface only needs a `subjectType` literal plus a branch in
   * `comments.resolveSubject`. Damage threads key on the report's `batchId`
   * (falling back to the report id for pre-`batchId` rows) so the sibling rows
   * one submission creates share a single conversation.
   */
  comments: defineTable({
    subjectType: commentSubjectTypeValue,
    subjectId: v.string(),
    authorUserId: v.string(),
    body: v.string(),
    mentionedUserIds: v.array(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_subject_and_createdAt", ["subjectType", "subjectId", "createdAt"]),

  eventFeedback: defineTable({
    eventId: v.id("events"),
    invoiceId: v.id("invoices"),
    sourceToken: v.string(),
    portal: v.union(v.literal("request"), v.literal("quote")),
    rating: v.number(),
    comments: v.string(),
    submittedAt: v.number(),
    createdAt: v.number(),
  })
    .index("by_invoiceId", ["invoiceId"])
    .index("by_eventId", ["eventId"])
    .index("by_createdAt", ["createdAt"]),

  /**
   * Internal post-mortem feedback from a day-of lead (or event manager) after
   * an event. One row per (event, user); the row is minted with a random token
   * when the post-event media email goes out, and the submission fields fill in
   * when the lead completes the form via `/postmortem/[token]`.
   */
  postMortemFeedback: defineTable({
    eventId: v.id("events"),
    userId: v.string(),
    token: v.string(),
    rating: v.optional(v.number()),
    peakTurnout: v.optional(v.number()),
    whatWentWell: v.optional(v.string()),
    whatCouldImprove: v.optional(v.string()),
    submittedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_token", ["token"])
    .index("by_eventId", ["eventId"])
    .index("by_eventId_and_userId", ["eventId", "userId"])
    .index("by_submittedAt", ["submittedAt"]),

  statusTransitions: defineTable({
    entityType: v.union(v.literal("eventRequest"), v.literal("event"), v.literal("invoice")),
    entityId: v.string(),
    fromStatus: v.optional(v.string()),
    toStatus: v.string(),
    at: v.number(),
    actorUserId: v.optional(v.string()),
    reasonCode: v.optional(v.string()),
    reasonNote: v.optional(v.string()),
  })
    .index("by_entityType_and_entityId", ["entityType", "entityId"])
    .index("by_entityType_and_at", ["entityType", "at"]),

  eventBandPayments: defineTable({
    eventId: v.id("events"),
    organizationId: v.string(),
    pricingMode: bandPaymentPricingModeValue,
    ratePerMemberPerHourUsd: v.optional(v.number()),
    performanceHours: v.optional(v.number()),
    memberCount: v.optional(v.number()),
    totalUsd: v.number(),
    designatedPayeeName: v.optional(v.string()),
    designatedPayeeEmail: v.optional(v.string()),
    designatedPayeeUserId: v.optional(v.string()),
    designatedPayeeMailingAddress: v.optional(v.string()),
    designatedPayeePayoutMethod: v.optional(
      v.union(v.literal("pickup"), v.literal("delivery")),
    ),
    status: bandPaymentStatusValue,
    /** When `status` last changed (the payouts pipeline shows "age in stage"). */
    statusChangedAt: v.optional(v.number()),
    /** When the payout left `draft` (the event ended and it joined the queue). */
    promotedAt: v.optional(v.number()),
    confirmationToken: v.string(),
    confirmationEmailSentAt: v.optional(v.number()),
    confirmationEmailNotificationId: v.optional(v.id("emailNotifications")),
    confirmationResendEmailId: v.optional(v.string()),
    confirmationSentByUserId: v.optional(v.string()),
    confirmationSentByName: v.optional(v.string()),
    confirmationSentByEmail: v.optional(v.string()),
    confirmedAt: v.optional(v.number()),
    signedByUserId: v.optional(v.string()),
    signatureTypedName: v.optional(v.string()),
    /** Legacy email-reply confirmation fields (no longer written). */
    confirmationReplyFrom: v.optional(v.string()),
    confirmationReplyBody: v.optional(v.string()),
    confirmationReplyEmailId: v.optional(v.string()),
    /**
     * Set when staff confirmed the payout with the artist by email instead of
     * the portal e-signature: a screenshot of the reply, and who attached it.
     */
    emailConfirmationStorageFileId: v.optional(v.id("_storage")),
    emailConfirmedByName: v.optional(v.string()),
    servicePaymentNumber: v.optional(v.string()),
    paidAt: v.optional(v.number()),
    paidByUserId: v.optional(v.string()),
    paidByName: v.optional(v.string()),
    paidByEmail: v.optional(v.string()),
    bandNotifiedAt: v.optional(v.number()),
    photoAlbumUrl: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_eventId", ["eventId"])
    .index("by_organizationId", ["organizationId"])
    .index("by_status", ["status"])
    .index("by_eventId_and_organizationId", ["eventId", "organizationId"])
    .index("by_confirmationToken", ["confirmationToken"])
    .index("by_paidAt", ["paidAt"])
    .index("by_servicePaymentNumber", ["servicePaymentNumber"]),

  eventPaymentProofSubmissions: defineTable({
    /** Absent when the quote is not the event's primary invoice (follow-up quotes). */
    eventId: v.optional(v.id("events")),
    invoiceId: v.id("invoices"),
    paymentMethod: paymentProofMethodValue,
    paymentReference: v.string(),
    financeContactEmail: v.optional(v.string()),
    status: v.optional(paymentProofSubmissionStatusValue),
    invalidatedAt: v.optional(v.number()),
    invalidatedByUserId: v.optional(v.string()),
    invalidationNote: v.optional(v.string()),
    submittedAt: v.number(),
    createdAt: v.number(),
  })
    .index("by_eventId", ["eventId"])
    .index("by_invoiceId", ["invoiceId"])
    .index("by_eventId_and_status", ["eventId", "status"]),

  /** GrantED (Stanford ASSU) accounts, as of the latest imported statement. */
  grantedAccounts: defineTable({
    accountNumber: v.string(),
    accountName: v.string(),
    /** GrantED's balance on the statement, net of pending requests. */
    balanceUsd: v.number(),
    /** `YYYY-MM-DD` the statement was run. */
    statementDate: v.string(),
    importedAt: v.number(),
    importedByUserId: v.string(),
  }).index("by_accountNumber", ["accountNumber"]),

  /**
   * Rows of imported GrantED account statements (`lib/grantedStatement.ts`).
   * `fingerprint` de-duplicates overlapping imports. Pending rows are a
   * snapshot: each import replaces the account's pending rows.
   */
  grantedLedgerEntries: defineTable({
    accountNumber: v.string(),
    /** `YYYY-MM-DD`. */
    postedOn: v.string(),
    source: v.string(),
    payee: v.optional(v.string()),
    description: v.string(),
    depositUsd: v.number(),
    withdrawalUsd: v.number(),
    balanceUsd: v.number(),
    pending: v.boolean(),
    fingerprint: v.string(),
    requestNumbers: v.array(v.string()),
    invoiceNumbers: v.array(v.string()),
    legacyInvoiceNumbers: v.array(v.string()),
    payoutNumbers: v.array(v.string()),
    grantedNumbers: v.array(v.string()),
    importedAt: v.number(),
  })
    .index("by_fingerprint", ["fingerprint"])
    .index("by_accountNumber_and_postedOn", ["accountNumber", "postedOn"])
    .index("by_accountNumber_and_pending", ["accountNumber", "pending"]),

  eventPullListItems: defineTable({
    eventId: v.id("events"),
    lineKind: v.optional(eventPullListLineKindValue),
    typeId: v.optional(v.id("inventoryTypes")),
    packageId: v.optional(v.id("inventoryPackages")),
    label: v.string(),
    quantityRequired: v.number(),
    quantityPulled: v.number(),
    quantityCheckedOut: v.number(),
    source: eventPullListSourceValue,
    sourcePackageId: v.optional(v.id("inventoryPackages")),
    sourceInvoiceLineKey: v.optional(v.string()),
    /** Package lines only: BOM types excluded by the source invoice's ala-carte discount. */
    excludedTypeIds: v.optional(v.array(v.id("inventoryTypes"))),
    sortOrder: v.number(),
    notes: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_eventId", ["eventId"])
    .index("by_eventId_and_sortOrder", ["eventId", "sortOrder"])
    .index("by_packageId", ["packageId"]),

  eventSeriesPullListItems: defineTable({
    seriesId: v.id("eventSeries"),
    lineKind: eventPullListLineKindValue,
    typeId: v.optional(v.id("inventoryTypes")),
    packageId: v.optional(v.id("inventoryPackages")),
    label: v.string(),
    quantityRequired: v.number(),
    source: eventPullListSourceValue,
    sourcePackageId: v.optional(v.id("inventoryPackages")),
    sourceInvoiceLineKey: v.optional(v.string()),
    /** Package lines only: BOM types excluded by the source invoice's ala-carte discount. */
    excludedTypeIds: v.optional(v.array(v.id("inventoryTypes"))),
    sortOrder: v.number(),
    notes: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_seriesId", ["seriesId"]),

  /**
   * Crew-initiated equipment borrow. Reviewed by admins; approval spawns an
   * internal ("private") Dry Rental event whose pull list drives the normal
   * scan-based checkout/return flow. Deliberately separate from `eventRequests`
   * — no billing profile, quote, or public client portal.
   */
  equipmentBorrowRequests: defineTable({
    status: v.union(
      v.literal("submitted"),
      v.literal("approved"),
      v.literal("rejected"),
      v.literal("cancelled"),
    ),
    requestNumber: v.string(),
    /** Unset when the request came through a one-time borrow link. */
    requesterUserId: v.optional(v.string()),
    requesterName: v.string(),
    requesterEmail: v.string(),
    /** The artist org (band / DJ) the request was made for; unset for Arbor staff. */
    requesterOrganizationId: v.optional(v.string()),
    requesterOrganizationName: v.optional(v.string()),
    /** The one-time link it was submitted through, and who on the team created that link. */
    borrowLinkId: v.optional(v.id("borrowRequestLinks")),
    borrowLinkCreatedByName: v.optional(v.string()),
    purpose: v.string(),
    /** Venue where the equipment will be used (snapshot of the venue path). */
    venueId: v.optional(v.id("venues")),
    venueName: v.optional(v.string()),
    /** The requester's answer to "Will the gear be used off campus?"; missing on older rows. */
    usedOffCampus: v.optional(v.boolean()),
    notes: v.optional(v.string()),
    startAt: v.number(),
    endAt: v.number(),
    lines: v.array(
      v.object({
        lineKind: eventPullListLineKindValue,
        typeId: v.optional(v.id("inventoryTypes")),
        packageId: v.optional(v.id("inventoryPackages")),
        label: v.string(),
        quantity: v.number(),
      }),
    ),
    /**
     * E-signed loan agreement (`@arbor/format` borrowAgreement), with the term
     * text frozen as signed. Required on submit; missing on older rows.
     */
    agreement: v.optional(
      v.object({
        version: v.string(),
        terms: v.array(v.object({ key: v.string(), text: v.string() })),
        signedName: v.string(),
        signedEmail: v.string(),
        /** Unset when signed through a one-time borrow link. */
        signedByUserId: v.optional(v.string()),
        signedAt: v.number(),
      }),
    ),
    reviewedByUserId: v.optional(v.string()),
    reviewedByUserName: v.optional(v.string()),
    reviewedAt: v.optional(v.number()),
    reviewNote: v.optional(v.string()),
    convertedEventId: v.optional(v.id("events")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_status_and_createdAt", ["status", "createdAt"])
    .index("by_createdAt", ["createdAt"])
    .index("by_requestNumber", ["requestNumber"])
    .index("by_requesterUserId_and_createdAt", ["requesterUserId", "createdAt"]),

  /**
   * One-time links the Operations team sends so someone without an account can
   * submit a borrow request. `expired` is set by a mutation scheduled at
   * `expiresAt`; submitting also checks the time.
   */
  borrowRequestLinks: defineTable({
    token: v.string(),
    status: v.union(
      v.literal("open"),
      v.literal("used"),
      v.literal("revoked"),
      v.literal("expired"),
    ),
    /** Who the link is for. Staff only; never shown on the public form. */
    label: v.optional(v.string()),
    createdByUserId: v.string(),
    createdByUserName: v.string(),
    createdAt: v.number(),
    expiresAt: v.number(),
    usedAt: v.optional(v.number()),
    borrowRequestId: v.optional(v.id("equipmentBorrowRequests")),
  }).index("by_token", ["token"]),

  /** An artist's one-time agreement to the borrowing courtesy terms (`@arbor/format` borrowAgreement). */
  borrowCourtesyAcceptances: defineTable({
    userId: v.string(),
    version: v.string(),
    organizationId: v.string(),
    acceptedAt: v.number(),
  }).index("by_userId_and_version", ["userId", "version"]),

  eventMarketingDesigns: defineTable({
    eventId: v.id("events"),
    assigneeUserId: v.optional(v.string()),
    imageUrl: v.optional(v.string()),
    caption: v.optional(v.string()),
    additionalLinks: v.optional(v.array(marketingDesignLinkValue)),
    /**
     * Optional Partiful cohost invite URL for Arbor staff. Never exposed on the
     * public event page — hosts can submit it from the request/quote portal.
     */
    partifulCohostUrl: v.optional(v.string()),
    status: marketingDesignStatusValue,
    instagramPostId: v.optional(v.string()),
    /** Public permalink (instagram.com/p/…) returned by PostPeer on success. */
    instagramPostUrl: v.optional(v.string()),
    publishedAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    createdByUserId: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_eventId", ["eventId"])
    .index("by_eventId_and_updatedAt", ["eventId", "updatedAt"])
    .index("by_updatedAt", ["updatedAt"])
    .index("by_assigneeUserId_and_updatedAt", ["assigneeUserId", "updatedAt"])
    .index("by_status", ["status"]),

  marketingPublishJobs: defineTable({
    designId: v.id("eventMarketingDesigns"),
    status: marketingPublishJobStatusValue,
    target: v.union(v.literal("instagram"), v.literal("website")),
    lastError: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_status", ["status"]),

  marketingPosts: defineTable({
    title: v.string(),
    slug: v.optional(v.string()),
    excerpt: v.optional(v.string()),
    kind: marketingPostKindValue,
    heroImageUrl: v.optional(v.string()),
    featuredStats: v.optional(v.array(marketingFeaturedStatValue)),
    contentJson: v.string(),
    published: v.boolean(),
    featured: v.boolean(),
    publishedAt: v.optional(v.number()),
    updatedByUserId: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_slug", ["slug"])
    .index("by_updatedAt", ["updatedAt"])
    .index("by_published_and_publishedAt", ["published", "publishedAt"])
    .index("by_published_and_featured", ["published", "featured"]),

  // Fixed-window counters backing the public-endpoint rate limiter. One row per
  // limiter key (e.g. `submitPublic:email@stanford.edu`). Pruned daily by cron.
  rateLimitHits: defineTable({
    key: v.string(),
    windowStartMs: v.number(),
    count: v.number(),
  })
    .index("by_key", ["key"])
    .index("by_windowStartMs", ["windowStartMs"]),

  /** Custom arbor.st short-link overrides (Worker → Convex lookup). */
  shortLinks: defineTable({
    slug: v.string(),
    destinationUrl: v.string(),
    label: v.optional(v.string()),
    enabled: v.boolean(),
    eventId: v.optional(v.id("events")),
    expiryMode: shortLinkExpiryModeValue,
    expiresAt: v.optional(v.number()),
    clickCount: v.number(),
    lastClickedAt: v.optional(v.number()),
    createdByUserId: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_slug", ["slug"])
    .index("by_eventId", ["eventId"])
    .index("by_updatedAt", ["updatedAt"])
    .index("by_expiresAt", ["expiresAt"]),

  /** Singleton row: global marketing feature flags. Extend with new fields as
   *  more sections gain admin-toggled marketing boosts. */
  marketingSettings: defineTable({
    /** When true, the public Open Mic sign-up form shows the Arbor Live intro
     *  slide (promo video background + socials link) before the form steps. */
    openMicMarketingBoost: v.boolean(),
    updatedAt: v.number(),
  }),

  /** Opt-in mailing list for the "This Week at Arbor" newsletter. Convex is the
   *  source of truth; subscribed rows are mirrored into a Resend segment so the
   *  actual broadcast send (and its unsubscribe/click metrics) happens there.
   *  Single opt-in: subscribing adds the address directly. The weekly Broadcast
   *  carries Resend's own per-recipient unsubscribe link. */
  newsletterSubscribers: defineTable({
    /** Normalized lowercase address. Unique per row (indexed). */
    email: v.string(),
    name: v.optional(v.string()),
    status: v.union(
      v.literal("subscribed"),
      v.literal("unsubscribed"),
    ),
    /** Where the opt-in came from, for reporting and future segmentation. */
    source: v.union(
      v.literal("landing"),
      v.literal("open_mic"),
      v.literal("events_page"),
      v.literal("admin"),
    ),
    /** Stable token for one-click unsubscribe + preference edits. */
    unsubscribeToken: v.string(),
    /** Resend contact id once mirrored into the newsletter segment. */
    resendContactId: v.optional(v.string()),
    /** Last mirror failure, surfaced in the admin list instead of swallowed. */
    syncError: v.optional(v.string()),
    confirmedAt: v.optional(v.number()),
    unsubscribedAt: v.optional(v.number()),
    lastBroadcastAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_email", ["email"])
    .index("by_status", ["status"])
    .index("by_unsubscribeToken", ["unsubscribeToken"]),

  /** Singleton guard for the weekly "This Week at Arbor" broadcast. Claimed in
   *  one atomic mutation before a send so concurrent admin clicks (or a cron and
   *  an admin) cannot create duplicate Resend broadcasts. */
  newsletterBroadcastState: defineTable({
    /** Label of the week the current or last send covers, e.g. "May 5 – May 11". */
    windowKey: v.string(),
    status: v.union(v.literal("sending"), v.literal("idle")),
    /** When the in-flight claim was taken; lets a crashed send expire. */
    startedAt: v.number(),
    lastSentAt: v.optional(v.number()),
    lastBroadcastId: v.optional(v.string()),
    updatedAt: v.number(),
  }),

  openMicSignups: defineTable({
    /** Event this sign-up belongs to. Open Mic is an add-on on events, so
     *  sign-ups are keyed to the event instead of a standalone night entity. */
    eventId: v.id("events"),
    name: v.string(),
    email: v.string(),
    whatTheyreDoing: v.string(),
    equipment: v.array(v.string()),
    /** Required when equipment includes "Background Music". */
    bgMusicLink: v.optional(v.string()),
    notes: v.optional(v.string()),
    /** "queued" = waiting in FCFS order, "current" = on stage now,
     *  "performed" = already went up, "removed" = crew dropped them. */
    status: v.union(
      v.literal("queued"),
      v.literal("current"),
      v.literal("performed"),
      v.literal("removed"),
    ),
    /** Strike counter for "Not here" presses. 0 → front of queue, 1 → back of
     *  queue, 2 → removed. Reset to 0 when a signup becomes current again. */
    skipsCount: v.number(),
    /** Monotonic order key (lower = earlier). New signups use Date.now();
     *  bumped-up signups get a value just below the current front to stay
     *  ahead of the rest of the queue. */
    position: v.number(),
    /** Epoch ms when status transitioned to "performed". For the leaderboard. */
    performedAt: v.optional(v.number()),
    submittedAt: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_eventId", ["eventId"])
    .index("by_eventId_and_position", ["eventId", "position"])
    .index("by_eventId_and_status", ["eventId", "status"])
    .index("by_status_and_performedAt", ["status", "performedAt"])
    .index("by_email", ["email"]),

  /** Public self-serve applications to join Arbor as a band/DJ. */
  bandApplications: defineTable({
    status: v.union(
      v.literal("submitted"),
      v.literal("approved"),
      v.literal("declined"),
    ),
    contactName: v.string(),
    contactEmail: v.string(),
    contactPhone: v.optional(v.string()),
    bandDisplayName: v.string(),
    oneLiner: v.optional(v.string()),
    bio: v.optional(v.string()),
    publicWebsiteUrl: v.optional(v.string()),
    publicInstagramUrl: v.optional(v.string()),
    publicYoutubeUrl: v.optional(v.string()),
    demoURL: v.optional(v.string()),
    /** Flexible artist links (label/url/icon). Supersedes the fixed public*Url fields. */
    artistLinks: v.optional(v.array(marketingDesignLinkValue)),
    publicHeroImageUrl: v.optional(v.string()),
    genres: v.optional(v.array(v.string())),
    organizationType: v.optional(artistOrganizationTypeValue),
    /** @deprecated Migrated into `organizationType`; kept for the backfill, drop later. */
    artistType: v.optional(v.string()),
    isSolo: v.boolean(),
    members: v.array(
      v.object({
        name: v.string(),
        email: v.optional(v.string()),
      }),
    ),
    submittedAt: v.number(),
    reviewedAt: v.optional(v.number()),
    reviewedByUserId: v.optional(v.string()),
    declineReason: v.optional(v.string()),
    organizationId: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_status", ["status"])
    .index("by_status_and_submittedAt", ["status", "submittedAt"])
    .index("by_contactEmail", ["contactEmail"])
    .index("by_submittedAt", ["submittedAt"]),

  /** Public self-serve applications to join Arbor Live crew / staff. */
  crewApplications: defineTable({
    status: v.union(
      v.literal("submitted"),
      v.literal("closed"),
      v.literal("trainee"),
      v.literal("converted"),
    ),
    name: v.string(),
    email: v.string(),
    phone: v.string(),
    heardAboutUs: v.string(),
    /** Free response: relevant experience, or why they are interested. */
    experience: v.optional(v.string()),
    vertical: v.union(
      v.literal("Operations"),
      v.literal("Crew"),
      v.literal("Trivia"),
      v.literal("Marketing"),
    ),
    discipline: v.optional(
      v.union(
        v.literal("Sound"),
        v.literal("Lights"),
        v.literal("Design"),
        v.literal("Photography"),
        v.literal("Videography"),
        v.literal("unsure"),
      ),
    ),
    crewAvailabilityDays: v.optional(
      v.array(v.union(v.literal("friday"), v.literal("saturday"))),
    ),
    stanfordPosition: stanfordPositionValue,
    gradYear: v.optional(v.number()),
    submittedAt: v.number(),
    reviewedAt: v.optional(v.number()),
    reviewedByUserId: v.optional(v.string()),
    convertedUserId: v.optional(v.string()),
    /** Invitation `convertToMember` created; links the row to its Notion checklist. Unset on older conversions. */
    invitationId: v.optional(v.string()),
    /** Admin handling the applicant (reaching out, the intro meeting). */
    assigneeUserId: v.optional(v.string()),
    /**
     * Outreach progress while `submitted`: reached out (Calendly sent), meeting
     * booked, met. Unset means nobody has reached out yet.
     */
    outreachStage: v.optional(
      v.union(v.literal("contacted"), v.literal("meeting_booked"), v.literal("met")),
    ),
    outreachUpdatedAt: v.optional(v.number()),
    outreachUpdatedByUserId: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_status", ["status"])
    .index("by_status_and_submittedAt", ["status", "submittedAt"])
    .index("by_email", ["email"])
    .index("by_submittedAt", ["submittedAt"]),

  /**
   * A warehouse printer/agent pair. The Pi reports its CUPS queue name; one row
   * per queue. `lastSeenAt` is written by the agent's ~10 min jittered heartbeat, so
   * edits to config should stay rare (there is normally a single printer).
   */
  printers: defineTable({
    queueName: v.string(),
    name: v.string(),
    enabled: v.boolean(),
    lastSeenAt: v.optional(v.number()),
    lastSeenStatus: v.optional(v.string()),
    lastError: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_queueName", ["queueName"])
    .index("by_enabled", ["enabled"]),

  /**
   * One print of one event document: the brief (re-enqueued when its source
   * changes), an event file attachment, or the event's marketing poster.
   */
  printJobs: defineTable({
    eventId: v.id("events"),
    printerId: v.id("printers"),
    status: printJobStatusValue,
    /** Missing means "brief". */
    kind: v.optional(printJobKindValue),
    /** Set for `event_file` jobs. */
    artifactId: v.optional(v.id("eventArtifacts")),
    /** Set for `poster` jobs. */
    designId: v.optional(v.id("eventMarketingDesigns")),
    /** Copies to print; missing means 1. */
    copies: v.optional(v.number()),
    /** Max updatedAt across the event + brief-relevant children. */
    sourceUpdatedAt: v.number(),
    fileName: v.string(),
    storageId: v.optional(v.id("_storage")),
    attempts: v.number(),
    claimedAt: v.optional(v.number()),
    /** Fences a claim: only the agent holding this token may complete/fail it. */
    claimToken: v.optional(v.string()),
    printedAt: v.optional(v.number()),
    error: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_eventId", ["eventId"])
    .index("by_printerId_and_status", ["printerId", "status"])
    .index("by_status_and_createdAt", ["status", "createdAt"]),

  /**
   * The latest hourly rain forecast, one row per `source` (`nws_stanford`).
   * `hours` is NWS's 7-day horizon (about 156 entries), replaced on every
   * good fetch and left alone when a fetch fails.
   */
  weatherForecasts: defineTable({
    source: v.string(),
    hours: v.array(
      v.object({
        startMs: v.number(),
        endMs: v.number(),
        /** NWS probabilityOfPrecipitation, 0-100; null counts as 0. */
        chance: v.number(),
      }),
    ),
    fetchedAt: v.number(),
  }).index("by_source", ["source"]),

  /**
   * A rain alert already sent for an event. One row per event and level, so
   * the notification can only go out once: the check inserts the row in the
   * same transaction that records the notifications.
   */
  eventRainAlerts: defineTable({
    eventId: v.id("events"),
    level: v.union(v.literal("chance"), v.literal("likely")),
    sentAt: v.number(),
  }).index("by_eventId_and_level", ["eventId", "level"]),

  /**
   * The Ring account behind the admin camera page (one row). Holds the
   * rotating refresh token, so only internal functions may read it.
   */
  ringConnection: defineTable({
    /** `ring-auth-cli` format (base64 `{ rt, hid }`); replaced on every refresh. */
    refreshToken: v.string(),
    hardwareId: v.string(),
    accessToken: v.optional(v.string()),
    accessTokenExpiresAt: v.optional(v.number()),
    status: v.union(v.literal("connected"), v.literal("error")),
    lastError: v.optional(v.string()),
    camera: v.optional(
      v.object({
        deviceId: v.number(),
        name: v.string(),
        locationId: v.string(),
        model: v.string(),
        batteryPercent: v.optional(v.number()),
        online: v.optional(v.boolean()),
      }),
    ),
    /** Clips are synced up to here; the next sync re-reads a short overlap. */
    syncedThrough: v.optional(v.number()),
    lastSyncedAt: v.optional(v.number()),
    connectedByUserId: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }),

  /** Recorded Ring clips (metadata + a stored thumbnail). The video stays at Ring. */
  ringClips: defineTable({
    dingId: v.string(),
    deviceId: v.number(),
    kind: v.union(v.literal("motion"), v.literal("ding"), v.literal("live"), v.literal("other")),
    rawKind: v.string(),
    createdAt: v.number(),
    durationSec: v.optional(v.number()),
    personDetected: v.boolean(),
    thumbnailStorageId: v.optional(v.id("_storage")),
  })
    .index("by_dingId", ["dingId"])
    .index("by_createdAt", ["createdAt"])
    .index("by_kind_and_createdAt", ["kind", "createdAt"]),

  /** Singleton: the weekly hash slot. Dates copy it when they are built. */
  hashingSettings: defineTable({
    /** 0 = Sunday … 6 = Saturday. */
    weekday: v.number(),
    /** Pacific `HH:mm`. */
    startTime: v.string(),
    durationMinutes: v.number(),
    spotsPerHash: v.number(),
    location: v.string(),
    updatedAt: v.number(),
    updatedBy: v.string(),
  }),

  /**
   * The Hashing add-on's sidecar: one row per hash, holding what an event has no
   * field for. Every live date has its event and the section block its crew sit
   * on. Only an `off` date may have neither, so an off week costs nothing until
   * someone switches it on.
   */
  hashDates: defineTable(
    v.union(
      v.object({
        ...hashDateFields,
        status: v.literal("off"),
        eventId: v.optional(v.id("events")),
        sectionBlockId: v.optional(v.id("eventScheduleBlocks")),
      }),
      v.object({
        ...hashDateFields,
        status: hashLiveDateStatusValue,
        eventId: v.id("events"),
        sectionBlockId: v.id("eventScheduleBlocks"),
      }),
    ),
  )
    .index("by_quarterId_and_dateKey", ["quarterId", "dateKey"])
    .index("by_status_and_dateKey", ["status", "dateKey"])
    .index("by_eventId", ["eventId"]),

  hashAvailability: defineTable({
    hashDateId: v.id("hashDates"),
    userId: v.string(),
    answer: hashAnswerValue,
  })
    .index("by_hashDateId_and_userId", ["hashDateId", "userId"])
    .index("by_userId_and_hashDateId", ["userId", "hashDateId"]),

  /** Per person per quarter, so it resets on its own when the quarter changes. */
  hashQuarterStanding: defineTable({
    userId: v.string(),
    quarterId: v.string(),
    standing: hashStandingValue,
  }).index("by_quarterId_and_userId", ["quarterId", "userId"]),

  /** Immutable published checklists; the highest version is current. */
  hashChecklistVersions: defineTable({
    version: v.number(),
    ...checklistTreeFields,
    publishedAt: v.number(),
    /** Absent on the seeded first version. */
    publishedBy: v.optional(v.string()),
  }).index("by_version", ["version"]),

  /** One row per tick, so people ticking side by side never contend. */
  hashChecks: defineTable({
    hashDateId: v.id("hashDates"),
    /** `areaId:kitId:itemId`: a shared kit's item ticks separately per area. */
    itemKey: v.string(),
    areaId: v.string(),
    status: hashCheckStatusValue,
    flagReason: v.optional(hashFlagReasonValue),
    note: v.optional(v.string()),
    byUserId: v.string(),
    resolvedAt: v.optional(v.number()),
    resolvedBy: v.optional(v.string()),
    damageReportId: v.optional(v.id("damageReports")),
  })
    .index("by_hashDateId_and_itemKey", ["hashDateId", "itemKey"])
    .index("by_status_and_resolvedAt", ["status", "resolvedAt"])
    .index("by_damageReportId", ["damageReportId"]),

  hashAreaClaims: defineTable({
    hashDateId: v.id("hashDates"),
    areaId: v.string(),
    userId: v.string(),
  }).index("by_hashDateId_and_areaId_and_userId", ["hashDateId", "areaId", "userId"]),

  /**
   * Reference photos of how an area, kit or item should look. Only `approved`
   * ones are visible to everyone; a `pending` one is the submitter's and ops'.
   */
  hashReferencePhotos: defineTable(
    v.union(
      v.object({ ...hashPhotoFields, status: v.literal("pending"), hashDateId: v.id("hashDates") }),
      v.object({
        ...hashPhotoFields,
        status: v.literal("approved"),
        /** Absent on a photo an admin added from the checklist editor. */
        hashDateId: v.optional(v.id("hashDates")),
        reviewedBy: v.string(),
        reviewedAt: v.number(),
      }),
    ),
  )
    .index("by_status", ["status"])
    .index("by_submittedBy_and_status", ["submittedBy", "status"]),

  /**
   * A staff member following a booking. Stores the record they clicked on;
   * `lib/bookingChain.ts` resolves the rest of the booking when it is read, so
   * a follow keeps working as a request becomes a quote and then an event.
   */
  bookingFollows: defineTable(
    v.union(
      v.object({
        kind: v.literal("request"),
        requestId: v.id("eventRequests"),
        userId: v.string(),
        createdAt: v.number(),
      }),
      v.object({
        kind: v.literal("invoice"),
        invoiceId: v.id("invoices"),
        userId: v.string(),
        createdAt: v.number(),
      }),
      v.object({
        kind: v.literal("event"),
        eventId: v.id("events"),
        userId: v.string(),
        createdAt: v.number(),
      }),
    ),
  )
    .index("by_requestId_and_userId", ["requestId", "userId"])
    .index("by_invoiceId_and_userId", ["invoiceId", "userId"])
    .index("by_eventId_and_userId", ["eventId", "userId"])
    .index("by_userId", ["userId"]),
});
