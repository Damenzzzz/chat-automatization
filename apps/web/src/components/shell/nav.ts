import {
  BookOpen,
  Bot,
  CalendarClock,
  ClipboardList,
  Landmark,
  Megaphone,
  MessagesSquare,
  Newspaper,
  Package,
  Plug,
  Settings,
  Shield,
  Sun,
  Users,
  Wallet,
  Workflow,
  Webhook,
  type LucideIcon,
} from "lucide-react";

type Access = { isOwner: boolean; isAdmin: boolean };

export type NavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  ownerOnly?: boolean;
  adminOnly?: boolean;
};

type NavGroup = { id: string; label: string; items: NavItem[] };

export const DAILY_TABS: NavItem[] = [
  { href: "/overview", label: "Сегодня", icon: Sun },
  { href: "/dialogs", label: "Диалоги", icon: MessagesSquare },
  { href: "/leads", label: "Заявки", icon: ClipboardList },
];

/** Закреплена внизу меню: видна без прокрутки на любом экране. */
export const SHOP_GROUP = "shop";

const NAV_GROUPS: NavGroup[] = [
  {
    id: "daily",
    label: "Каждый день",
    items: [
      ...DAILY_TABS,
      { href: "/schedule", label: "Запись", icon: CalendarClock },
      { href: "/customers", label: "Покупатели", icon: Users },
    ],
  },
  {
    id: "bot",
    label: "Бот",
    items: [
      { href: "/bot", label: "Сборка бота", icon: Bot },
      { href: "/products", label: "Товары", icon: Package },
      { href: "/knowledge", label: "База знаний", icon: BookOpen },
      { href: "/channels", label: "Каналы", icon: Plug, ownerOnly: true },
      { href: "/services", label: "Автоматизации", icon: Workflow },
      { href: "/integrations", label: "Интеграции", icon: Webhook, ownerOnly: true },
    ],
  },
  {
    id: "growth",
    label: "Новые продажи",
    items: [
      { href: "/marketing", label: "Рассылки", icon: Megaphone },
      { href: "/posts", label: "Посты", icon: Newspaper },
      { href: "/tenders", label: "Закупки", icon: Landmark },
    ],
  },
  {
    id: SHOP_GROUP,
    label: "Магазин",
    items: [
      { href: "/balance", label: "Баланс", icon: Wallet, ownerOnly: true },
      { href: "/settings", label: "Настройки", icon: Settings },
    ],
  },
  {
    id: "admin",
    label: "Команда Satushy",
    items: [{ href: "/admin", label: "Администрирование", icon: Shield, adminOnly: true }],
  },
];

/** Команде Satushy разделы магазина закрыты в API: нужен вход от имени владельца. */
export function visibleNavGroups({ isOwner, isAdmin }: Access): NavGroup[] {
  return NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) =>
      isAdmin ? item.adminOnly : !item.adminOnly && (!item.ownerOnly || isOwner),
    ),
  })).filter((group) => group.items.length > 0);
}
