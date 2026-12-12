import { create } from "zustand";
import { devtools } from "zustand/middleware";
import { immer } from "zustand/middleware/immer";
import type { Prisma } from "@wavtopia/core-storage";
import { api, apiEvents } from "@/api/client";

type Notification = Prisma.NotificationGetPayload<{}>;

interface NotificationState {
  unreadCount: number;
  notifications: Notification[];
}

interface NotificationActions {
  setUnreadCount: (count: number) => void;
  setNotifications: (notifications: Notification[]) => void;
  refreshUnreadCount: (token: string) => Promise<void>;
}

type NotificationStore = NotificationState & NotificationActions;

export const useNotificationStore = create<NotificationStore>()(
  devtools(
    immer((set) => ({
      // State
      unreadCount: 0,
      notifications: [],

      // Actions
      setUnreadCount: (count) =>
        set((state) => {
          state.unreadCount = count;
        }),
      setNotifications: (notifications) =>
        set((state) => {
          state.notifications = notifications;
        }),
      refreshUnreadCount: async (token) => {
        try {
          const { count } = await api.notifications.getUnreadCount(token);
          set((state) => {
            state.unreadCount = count;
          });
        } catch (error) {
          console.error("Failed to load unread count:", error);
        }
      },
    }))
  )
);

// When a request returns a new notification, increment the unread count.
// TODO: Fix the edge case where the unread count is refreshed between the notification being
// created and received, which could result in the latest count being added to incorrectly.
apiEvents.onNotification(() => {
  const { unreadCount, setUnreadCount } = useNotificationStore.getState();
  setUnreadCount(unreadCount + 1);
});
