interface Category {
  id: number;
  name: string;
}

interface CategoryNode extends Category {
  children?: readonly Category[];
}

interface CategoryChoice {
  id: string;
  label: string;
  aliases: string[];
  group?: boolean;
  groupLabel?: string;
}

const categoryAliases: Record<string, string[]> = {
  'dining out': ['restaurants', 'eating out'],
  restaurants: ['dining out', 'eating out'],
};

const uncategorizedId = 0;
const uncategorized = {
  id: String(uncategorizedId),
  label: 'Uncategorized',
  aliases: ['no category'],
};

export function categoryKey(id: number | null) {
  return String(id ?? uncategorizedId);
}

export function categoryFromKey(key: string) {
  const id = Number(key);
  return id === uncategorizedId ? null : id;
}

function choice(category: Category, groupLabel?: string): CategoryChoice {
  return {
    id: categoryKey(category.id),
    label: category.name,
    groupLabel,
    aliases: [
      ...(categoryAliases[category.name.toLowerCase()] ?? []),
      ...(groupLabel ? [groupLabel] : []),
    ],
  };
}

export function createCategories(categories: readonly CategoryNode[]) {
  const names = new Map<number, string>();
  const members = new Map<number, number[]>();
  const parents = new Map<number, number>();
  const filterChoices: CategoryChoice[] = [uncategorized];

  for (const category of categories) {
    names.set(category.id, category.name);
    filterChoices.push({...choice(category), group: category.children !== undefined});
    if (category.children) {
      members.set(
        category.id,
        category.children.map(child => child.id),
      );
      for (const child of category.children) {
        names.set(child.id, child.name);
        parents.set(child.id, category.id);
        filterChoices.push(choice(child, category.name));
      }
    }
  }

  return {
    filterChoices,
    assignableChoices: filterChoices.filter(item => !item.group),
    groupIds: new Set(members.keys()),
    parentOf: (id: number) => parents.get(id),
    nameOf(id: number | null) {
      const key = id ?? uncategorizedId;
      return key === uncategorizedId
        ? uncategorized.label
        : (names.get(key) ?? `Category ${key}`);
    },
    matcher(keys: readonly string[]) {
      const ids = new Set(
        keys.flatMap(key => {
          const id = Number(key);
          return [id, ...(members.get(id) ?? [])];
        }),
      );
      return (id: number | null) => !ids.size || ids.has(id ?? uncategorizedId);
    },
  };
}

export type Categories = ReturnType<typeof createCategories>;
const emptyCategories = createCategories([]);

export function categoriesFor(categories?: Categories) {
  return categories ?? emptyCategories;
}
