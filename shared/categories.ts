import type { CategoryNode } from "./types.ts";

export const CATEGORY_LABELS_ZHTW: Record<string, string> = {
  EQUIPMENT: "裝備",
  WEAPON: "武器",
  ARMOUR: "防具",
  ACCESSORY: "飾品",
  CONSUME: "消耗",
  ETC: "其他",
  CASH: "商城",
  CONSUME_OTHER: "其他消耗",
  OnehandedSword: "單手劍",
  TwohandedSword: "雙手劍",
  OnehandedAxe: "單手斧",
  TwohandedAxe: "雙手斧",
  OnehandedClub: "單手棍",
  TwohandedClub: "雙手棍",
  Spear: "槍",
  Polearm: "矛",
  Bow: "弓",
  Crossbow: "弩",
  Wand: "短杖",
  Staff: "長杖",
  Claw: "拳套",
  Dagger: "短劍",
  Blade: "雙刀",
  DualBowgun: "雙弩槍",
  MagicArrow: "魔力箭矢",
  Knuckle: "指虎",
  Gun: "火槍",
  Helmet: "頭盔",
  Top: "上衣",
  Bottom: "下衣",
  Longcoat: "套服",
  Gloves: "手套",
  Shoes: "鞋子",
  Cape: "披風",
  Shield: "盾牌",
  Earring: "耳環",
  FaceAccessory: "臉飾",
  Pendant: "墜飾",
  Ring: "戒指",
  Medal: "勳章",
  Extended: "擴充裝備",
  Scroll: "卷軸",
  Throwing: "飛鏢",
  Arrow: "箭",
  Bullet: "子彈",
  Capsule: "膠囊",
  Cube: "方塊",
  ProtectCharm: "保護符",
  CASH_Equipment_Helmet: "帽子",
  CASH_Equipment_Top: "上衣",
  CASH_Equipment_Bottom: "下衣",
  CASH_Equipment_Longcoat: "套服",
  CASH_Equipment_Gloves: "手套",
  CASH_Equipment_Shoes: "鞋子",
  CASH_Equipment_Cape: "披風",
  CASH_Equipment_Shield: "盾牌",
  CASH_Equipment_FaceAccessory: "臉飾",
  CASH_Equipment_EyeAccessory: "眼飾",
  CASH_Equipment_MSWRing: "戒指",
  CASH_Equipment_NameTagRing: "名牌戒指",
  CASH_Equipment_ChatBalloonRing: "聊天戒指",
  CASH_Equipment_Weapon: "單手武器",
  CASH_Equipment_TwoHand_Weapon: "雙手武器",
  CASH_Equipment_Throwing: "飛鏢",
  CASH_Consume: "消耗",
  Pet: "寵物",
  PetEquipment: "寵物裝備",
};

export const FALLBACK_CATEGORY_TREE: CategoryNode[] = [
  {
    label: "裝備",
    value: "EQUIPMENT",
    children: [
      {
        label: "武器",
        value: "WEAPON",
        children: [
          { label: "單手劍", value: "OnehandedSword" },
          { label: "雙手劍", value: "TwohandedSword" },
          { label: "單手斧", value: "OnehandedAxe" },
          { label: "雙手斧", value: "TwohandedAxe" },
          { label: "單手棍", value: "OnehandedClub" },
          { label: "雙手棍", value: "TwohandedClub" },
          { label: "槍", value: "Spear" },
          { label: "矛", value: "Polearm" },
          { label: "弓", value: "Bow" },
          { label: "弩", value: "Crossbow" },
          { label: "短杖", value: "Wand" },
          { label: "長杖", value: "Staff" },
          { label: "拳套", value: "Claw" },
          { label: "短劍", value: "Dagger" },
          { label: "雙刀", value: "Blade", apiMainType: "SHIELD" },
          { label: "雙弩槍", value: "DualBowgun" },
          { label: "魔力箭矢", value: "MagicArrow", apiMainType: "SHIELD" },
          { label: "指虎", value: "Knuckle" },
          { label: "火槍", value: "Gun" },
        ],
      },
      {
        label: "防具",
        value: "ARMOUR",
        apiCategory: "EQUIPMENT_ARMOUR",
        children: [
          { label: "頭盔", value: "Helmet", apiMainType: "ACCESSORY" },
          { label: "上衣", value: "Top" },
          { label: "下衣", value: "Bottom" },
          { label: "套服", value: "Longcoat" },
          { label: "手套", value: "Gloves", apiMainType: "ACCESSORY" },
          { label: "鞋子", value: "Shoes", apiMainType: "ACCESSORY" },
          { label: "披風", value: "Cape", apiMainType: "ACCESSORY" },
          { label: "盾牌", value: "Shield", apiMainType: "SHIELD" },
        ],
      },
      {
        label: "飾品",
        value: "ACCESSORY",
        apiCategory: "EQUIPMENT_ACCESSORY",
        children: [
          { label: "耳環", value: "Earring" },
          { label: "臉飾", value: "FaceAccessory" },
          { label: "墜飾", value: "Pendant" },
          { label: "戒指", value: "Ring" },
          { label: "勳章", value: "Medal" },
        ],
      },
    ],
  },
  {
    label: "消耗",
    value: "CONSUME",
    children: [
      { label: "卷軸", value: "Scroll" },
      { label: "飛鏢", value: "Throwing" },
      { label: "箭", value: "Arrow" },
      { label: "子彈", value: "Bullet" },
      { label: "膠囊", value: "Capsule" },
      { label: "方塊", value: "Cube" },
      { label: "保護符", value: "ProtectCharm" },
      { label: "其他消耗", value: "CONSUME_OTHER", apiCategory: "CONSUME_OTHER" },
    ],
  },
  { label: "其他", value: "ETC" },
  {
    label: "商城",
    value: "CASH",
    apiMainType: "CASH",
    children: [
      { label: "帽子", value: "CASH_Equipment_Helmet" },
      { label: "上衣", value: "CASH_Equipment_Top" },
      { label: "下衣", value: "CASH_Equipment_Bottom" },
      { label: "套服", value: "CASH_Equipment_Longcoat" },
      { label: "手套", value: "CASH_Equipment_Gloves" },
      { label: "鞋子", value: "CASH_Equipment_Shoes" },
      { label: "披風", value: "CASH_Equipment_Cape" },
      { label: "盾牌", value: "CASH_Equipment_Shield" },
      { label: "臉飾", value: "CASH_Equipment_FaceAccessory" },
      { label: "眼飾", value: "CASH_Equipment_EyeAccessory" },
      { label: "戒指", value: "CASH_Equipment_MSWRing" },
      { label: "名牌戒指", value: "CASH_Equipment_NameTagRing" },
      { label: "聊天戒指", value: "CASH_Equipment_ChatBalloonRing" },
      { label: "單手武器", value: "CASH_Equipment_Weapon" },
      { label: "雙手武器", value: "CASH_Equipment_TwoHand_Weapon" },
      { label: "飛鏢", value: "CASH_Equipment_Throwing" },
      { label: "消耗", value: "CASH_Consume" },
      { label: "寵物", value: "Pet" },
      { label: "寵物裝備", value: "PetEquipment" },
    ],
  },
];

const TOP_CATEGORY_ORDER = ["EQUIPMENT", "CONSUME", "ETC", "CASH"];
const NON_EQUIP_ROOTS = new Set(["CONSUME", "ETC", "CASH"]);

function mergeCashOrder(nodes: CategoryNode[]): CategoryNode[] {
  const copy = [...nodes];
  const pairs: [string, string][] = [
    ["CASH_Equipment_Cape", "CASH_Equipment_Shield"],
    ["CASH_Equipment_MSWRing", "CASH_Equipment_NameTagRing"],
    ["CASH_Equipment_NameTagRing", "CASH_Equipment_ChatBalloonRing"],
  ];
  for (const [anchor, target] of pairs) {
    const targetIdx = copy.findIndex((c) => c.value === target);
    if (targetIdx < 0 || !copy.some((c) => c.value === anchor)) continue;
    const [moved] = copy.splice(targetIdx, 1);
    const anchorIdx = copy.findIndex((c) => c.value === anchor);
    copy.splice(anchorIdx + 1, 0, moved);
  }
  return copy;
}

function mergeCategoryNode(
  fallback: CategoryNode | undefined,
  upstream: CategoryNode,
): CategoryNode {
  const mergedChildren = mergeChildList(fallback?.children, upstream.children, upstream.value === "CASH");
  return {
    ...fallback,
    ...upstream,
    apiCategory: upstream.apiCategory ?? fallback?.apiCategory,
    apiMainType: upstream.apiMainType ?? fallback?.apiMainType,
    children: mergedChildren,
  };
}

function mergeChildList(
  fallbackChildren: CategoryNode[] | undefined,
  upstreamChildren: CategoryNode[] | undefined,
  isCashRoot: boolean,
): CategoryNode[] | undefined {
  if (!upstreamChildren || upstreamChildren.length === 0) {
    return fallbackChildren;
  }
  const fallbackByValue = new Map((fallbackChildren ?? []).map((c) => [c.value, c]));
  const seen = new Set<string>();
  const merged: CategoryNode[] = [];

  for (const child of upstreamChildren) {
    seen.add(child.value);
    merged.push(mergeCategoryNode(fallbackByValue.get(child.value), child));
  }
  if (isCashRoot && fallbackChildren) {
    for (const fb of fallbackChildren) {
      if (!seen.has(fb.value)) merged.push(fb);
    }
    return mergeCashOrder(merged);
  }
  return merged;
}

export function mergeCategoryTree(upstreamCategories: CategoryNode[] | undefined): CategoryNode[] {
  if (!upstreamCategories || upstreamCategories.length === 0) {
    return FALLBACK_CATEGORY_TREE;
  }
  const byValue = new Map<string, CategoryNode>();
  for (const node of FALLBACK_CATEGORY_TREE) {
    byValue.set(node.value, node);
  }
  for (const node of upstreamCategories) {
    const fallback = byValue.get(node.value);
    byValue.set(node.value, mergeCategoryNode(fallback, node));
  }
  return [...byValue.values()].sort((a, b) => {
    const ia = TOP_CATEGORY_ORDER.indexOf(a.value.toUpperCase());
    const ib = TOP_CATEGORY_ORDER.indexOf(b.value.toUpperCase());
    return (ia < 0 ? TOP_CATEGORY_ORDER.length : ia) - (ib < 0 ? TOP_CATEGORY_ORDER.length : ib);
  });
}

export function getCategoryLabelZhTw(node: Pick<CategoryNode, "value" | "label">): string {
  return CATEGORY_LABELS_ZHTW[node.value] ?? node.label;
}

export function findCategoryPath(
  tree: CategoryNode[],
  value: string,
  trail: CategoryNode[] = [],
): CategoryNode[] | null {
  for (const node of tree) {
    const nextTrail = [...trail, node];
    if (node.value === value) return nextTrail;
    if (node.children) {
      const found = findCategoryPath(node.children, value, nextTrail);
      if (found) return found;
    }
  }
  return null;
}

export interface ResolvedCategoryParams {
  itemCategory?: string;
  itemMainType?: string;
  itemSubType?: string;
  requiresSubtype: boolean;
  supportsOptionFilters: boolean;
  supportsJobFilter: boolean;
}

/** Matches upstream Rt/dt/xt/Ft category-to-API param mapping in Marketplace-B4yHaBO4.js. */
export function resolveCategoryApiParams(
  tree: CategoryNode[],
  selectedValue: string | null,
): ResolvedCategoryParams {
  if (!selectedValue) {
    return { requiresSubtype: false, supportsOptionFilters: false, supportsJobFilter: true };
  }
  const path = findCategoryPath(tree, selectedValue);
  if (!path || path.length === 0) {
    return { requiresSubtype: false, supportsOptionFilters: false, supportsJobFilter: true };
  }
  const [root, second, third] = path;
  const leaf = path[path.length - 1];
  const isNonEquip = NON_EQUIP_ROOTS.has(root.value);
  const requiresSubtype = root.value === "EQUIPMENT" && path.length === 1;
  const supportsOptionFilters = root.value === "EQUIPMENT" && path.length >= 2;
  const supportsJobFilter = !isNonEquip;

  const itemCategory = leaf.apiCategory;
  const itemMainType =
    itemCategory
      ? undefined
      : isNonEquip
        ? root.value
        : leaf.apiMainType ?? (path.length >= 2 ? second?.value : root.value);

  const itemSubType =
    itemCategory
      ? undefined
      : isNonEquip
        ? second?.value
        : path.length === 3
          ? third?.value
          : undefined;

  return {
    itemCategory,
    itemMainType,
    itemSubType,
    requiresSubtype,
    supportsOptionFilters,
    supportsJobFilter,
  };
}
