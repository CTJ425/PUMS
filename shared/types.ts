export interface UpstreamEnvelope<T> {
  code: string;
  message: string;
  data: T;
}

export interface MarketStatus {
  closed: boolean;
  reopenAt: string | null;
}

export interface CategoryNode {
  label: string;
  value: string;
  apiCategory?: string;
  apiMainType?: string;
  typeBits?: string[];
  children?: CategoryNode[];
}

export interface CategoriesResponse {
  version: number;
  categories: CategoryNode[];
}

export interface ItemRequirement {
  level: number | null;
  str: number | null;
  dex: number | null;
  int: number | null;
  luk: number | null;
  pop: number | null;
  jobs: string[];
  gender: string | null;
}

export type ExtraRecord = Record<string, unknown>;

export interface GroupedItem {
  itemMainType: string;
  itemSubType: string | null;
  itemCode: string;
  itemName: string;
  itemOption: ExtraRecord | null;
  onSaleCount: number;
  maxPrice: number;
  minPrice: number;
  latestCreatedAt: string;
  itemRequirement: ItemRequirement | null;
}

export interface PagedResponse<T> {
  size: number;
  hasNext: boolean;
  nextCursor: string | null;
  items: T[];
}

export interface SellerListing {
  listingId: string | null;
  itemCode: string;
  itemName: string;
  /** Per-unit price in mesos (upstream already returns per-unit price). */
  price: number;
  quantity: number;
  sellerName: string;
  status: string;
  createdAt: string;
  expiresDate: string;
  extra: ExtraRecord | null;
}

export interface TimeseriesPoint {
  bucketDate: string;
  sampleCount: number;
  totalQuantity: number;
  averagePrice: number;
  medianPrice: number;
  minPrice: number;
  maxPrice: number;
}

export interface TimeseriesResponse {
  from: string;
  to: string;
  optionKey: string;
  merged: boolean;
  priceBasis: "ALL" | "EXACT" | "POTENTIAL_GRADE" | "PARTIAL" | string;
  points: TimeseriesPoint[];
}

export interface NameLocaleEntry {
  ko: string;
  zhTw?: string;
  zhCn?: string;
  en?: string;
  ja?: string;
  i?: number;
}

export type NameLocaleDictionary = Record<string, NameLocaleEntry>;

export interface GameInfoItem {
  itemId: string;
  marketItemId?: string;
  name: string;
  mainType: string;
  subType: string;
  level?: number;
  jobs?: string[];
  stats?: Record<string, unknown>;
  price?: number;
  img?: string;
  req?: Record<string, number>;
  loc?: {
    en?: string;
    ja?: string;
    zhCn?: string;
    zhTw?: string;
  };
}

export interface GameInfoItemsFile {
  generatedAt: string;
  items: GameInfoItem[];
}

export interface WatchlistItem {
  id: string;
  owner_discord_id?: string;
  item_key: string;
  item_code: string;
  item_main_type: string;
  item_sub_type: string | null;
  item_name_ko: string;
  item_name_zhtw: string | null;
  extra_filter: Record<string, string>;
  target_price: number | null;
  is_active: boolean;
  last_synced_at: string | null;
  last_alerted_at?: string | null;
  last_alerted_price?: number | null;
  created_at: string;
  updated_at: string;
  latest_snapshot?: PriceSnapshotSummary | null;
}

export interface DiscordUser {
  id: string;
  username: string;
  globalName: string | null;
  avatarUrl: string | null;
}

export interface DiscordAuthStatus {
  configured: boolean;
  authenticated: boolean;
  user: DiscordUser | null;
  guildRestricted?: boolean;
}

export interface DiscordWebhookStatus {
  configured: boolean;
  verified: boolean;
  enabled: boolean;
  preview: string | null;
  invalidReason: string | null;
  pendingVerification: boolean;
  lastVerifySentAt: string | null;
}

export interface PriceSnapshotSummary {
  id?: number;
  item_key: string;
  bucket_ts: string;
  on_sale_count: number;
  has_more_listings: boolean;
  min_price: number | null;
  max_price: number | null;
  captured_at: string;
}

export interface BenchmarkEntry {
  avgPrice30d: number | null;
  sampleDays: number;
  rateLimited?: boolean;
}

export interface BenchmarksResponse {
  benchmarks: Record<string, BenchmarkEntry>;
}
