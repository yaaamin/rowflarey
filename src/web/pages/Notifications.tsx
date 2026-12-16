import { Link } from "@tanstack/react-router";
import { productName } from "../../shared/product";
import { NotificationList, NotificationToasts } from "../NotificationBell";
import { useAppearance } from "../preferences";
import { Icon, Logo } from "../ui";
import "./pages.css";

export default function Notifications({ userId }: { userId: string }) {
  useAppearance(userId);
  return (
    <div className="app-page">
      <NotificationToasts />
      <header className="topbar">
        <Link to="/" className="brand"><Logo size={24} /> <span className="brand-text">{productName}</span></Link>
        <span className="topbar-sep" />
        <Link to="/" className="btn btn-ghost btn-sm"><Icon name="back" size={14} /> Back to bases</Link>
      </header>
      <NotificationList showAll />
    </div>
  );
}
