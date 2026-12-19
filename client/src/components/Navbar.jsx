import { NavLink, useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import Logo from "./ui/Logo";
import ThemeToggle from "./ui/ThemeToggle";

const NAV_ITEMS = [
  { to: "/dashboard", label: "Dashboard" },
  { to: "/bookmarks", label: "Bookmarks" },
  { to: "/discover", label: "Discover" },
  { to: "/folders", label: "Folders" },
];

export default function Navbar({ onAddClick, pendingDiscoverCount = 0 }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  const handleLogout = () => {
    logout();
    navigate("/", { replace: true });
  };

  return (
    <header className="sticky top-0 z-30 bg-[#fafafa]/85 dark:bg-black/85 backdrop-blur-md border-b border-[#ebebeb] dark:border-[#242424]">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
        <div className="flex items-center gap-6">
          <Logo to="/dashboard" />

          <nav aria-label="Main navigation" className="hidden md:flex items-center gap-1">
            {NAV_ITEMS.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) =>
                  `px-3 py-1.5 rounded-md text-[13px] font-medium transition-colors inline-flex items-center gap-1.5 ${
                    isActive
                      ? "bg-black/[0.06] dark:bg-white/[0.1] text-[#171717] dark:text-white"
                      : "text-[#666] dark:text-[#a1a1a1] hover:text-[#171717] dark:hover:text-white"
                  }`
                }
              >
                <span>{item.label}</span>
                {item.to === "/discover" && pendingDiscoverCount > 0 && (
                  <span className="px-1.5 py-0.2 rounded-full text-[10.5px] font-semibold bg-[#0070f3]/15 text-[#0070f3] dark:text-[#52a8ff]">
                    {pendingDiscoverCount}
                  </span>
                )}
              </NavLink>
            ))}
          </nav>
        </div>

        <div className="flex items-center gap-2 sm:gap-3">
          <ThemeToggle />

          {onAddClick && (
            <button onClick={onAddClick} className="btn-primary h-8 px-3 sm:px-3.5 text-[13px]">
              <svg
                xmlns="http://www.w3.org/2000/svg"
                className="w-4 h-4"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
              </svg>
              <span className="hidden sm:inline">Add bookmark</span>
            </button>
          )}

          {user && (
            <div className="flex items-center gap-3 pl-3 border-l border-black/10 dark:border-white/10">
              <div
                title={user.name}
                className="w-7 h-7 rounded-full bg-gradient-to-br from-[#0070f3] via-[#8e4ec6] to-[#e93d82] text-white flex items-center justify-center text-xs font-semibold"
              >
                {user.name?.charAt(0).toUpperCase()}
              </div>
              <button onClick={handleLogout} className="btn-ghost h-8 px-2 text-[13px]">
                Log out
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Mobile navigation strip */}
      <nav
        aria-label="Mobile navigation"
        className="flex md:hidden items-center gap-1 px-4 py-2 border-t border-[#ebebeb] dark:border-[#242424] overflow-x-auto"
      >
        {NAV_ITEMS.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            className={({ isActive }) =>
              `px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap inline-flex items-center gap-1.5 ${
                isActive
                  ? "bg-black/[0.07] dark:bg-white/[0.12] text-[#171717] dark:text-white"
                  : "text-[#666] dark:text-[#a1a1a1]"
              }`
            }
          >
            <span>{item.label}</span>
            {item.to === "/discover" && pendingDiscoverCount > 0 && (
              <span className="px-1.5 rounded-full text-[10px] font-semibold bg-[#0070f3]/15 text-[#0070f3] dark:text-[#52a8ff]">
                {pendingDiscoverCount}
              </span>
            )}
          </NavLink>
        ))}
      </nav>
    </header>
  );
}
