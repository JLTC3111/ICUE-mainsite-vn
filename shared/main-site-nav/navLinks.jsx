import { MAIN_SITE_PAGE_PATHS, newsroomUrl, normalizeUiLocale } from '../site-routes/mainSitePaths.js';
import { customerChatroomUrl } from '../site-routes/customerChatroom.js';

const IconHome = () => (
  <svg width="20px" height="20px" viewBox="0 0 24 24" fill="none" strokeWidth="1.5" aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="m2.25 12 8.954-8.955c.44-.439 1.152-.439 1.591 0L21.75 12M4.5 9.75v10.125c0 .621.504 1.125 1.125 1.125H9.75v-4.875c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125V21h4.125c.621 0 1.125-.504 1.125-1.125V9.75" stroke="currentColor" />
    <path strokeLinecap="round" strokeLinejoin="round" d="M10 21h4" />
  </svg>
);

const IconOrg = () => (
  <svg fill="currentColor" height="22.5px" width="22.5px" viewBox="0 0 448 448" aria-hidden="true">
    <path d="M408,288h-16v-40c0-22-18-40-40-40H232v-48h16c22,0,40-18,40-40V88c0-22-18-40-40-40h-48c-22,0-40,18-40,40v32c0,22,18,40,40,40h16v48H96c-22,0-40,18-40,40v40H40c-22,0-40,18-40,40v32c0,22,18,40,40,40h48c22,0,40-18,40-40v-32c0-22-18-40-40-40H72v-40c0-13.2,10.8-24,24-24h120v64h-16c-22,0-40,18-40,40v32c0,22,18,40,40,40h48c22,0,40-18,40-40v-32c0-22-18-40-40-40h-16v-64h120c13.2,0,24,10.8,24,24v40h-16c-22,0-40,18-40,40v32c0,22,18,40,40,40h48c22,0,40-18,40-40v-32C448,306,430,288,408,288z" />
  </svg>
);

const IconWork = () => (
  <svg width="20px" height="20px" viewBox="0 0 24 24" fill="none" strokeWidth="1.5" stroke="currentColor" aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M20.25 14.15v4.25c0 1.094-.787 2.036-1.872 2.18-2.087.277-4.216.42-6.378.42s-4.291-.143-6.378-.42c-1.085-.144-1.872-1.086-1.872-2.18v-4.25m16 0V11a2 2 0 0 0-2-2h-1.5M4.75 14.15V11A2 2 0 0 1 6.75 9H8m8 0V6.75A2.25 2.25 0 0 0 13.75 4.5h-3.5A2.25 2.25 0 0 0 8 6.75V9m0 0h8" />
  </svg>
);

const IconProjects = () => (
  <svg width="20px" height="20px" viewBox="0 0 24 24" fill="none" strokeWidth="1.5" stroke="currentColor" aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 15.75l5.159-5.159a2.25 2.25 0 0 1 3.182 0l5.159 5.159m-1.5-1.5 1.409-1.409a2.25 2.25 0 0 1 3.182 0l2.909 2.909m-18 3.75h16.5a1.5 1.5 0 0 0 1.5-1.5V6a1.5 1.5 0 0 0-1.5-1.5H3.75A1.5 1.5 0 0 0 2.25 6v12a1.5 1.5 0 0 0 1.5 1.5Zm10.5-11.25h.008v.008h-.008V8.25Zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Z" />
  </svg>
);

const IconNews = () => (
  <svg width="20px" height="20px" viewBox="0 0 24 24" fill="none" strokeWidth="1.5" stroke="currentColor" aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M20.25 8.511c.884.284 1.5 1.128 1.5 2.097v4.286c0 1.136-.847 2.1-1.98 2.193-.34.027-.68.052-1.02.072v3.091l-3-3c-1.354 0-2.694-.055-4.02-.163a2.115 2.115 0 0 1-.825-.242m9.345-8.334a2.126 2.126 0 0 0-.476-.095 48.64 48.64 0 0 0-8.048 0c-1.131.094-1.976 1.057-1.976 2.192v4.286c0 .837.46 1.58 1.155 1.951m9.345-8.334V6.637c0-1.621-1.152-3.026-2.76-3.235A48.455 48.455 0 0 0 11.25 3c-2.115 0-4.198.137-6.24.402-1.608.209-2.76 1.614-2.76 3.235v6.226c0 1.621 1.152 3.026 2.76 3.235.577.075 1.157.14 1.74.194V21l4.155-4.155" />
  </svg>
);

const IconAbout = () => (
  <svg width="20px" height="20px" viewBox="0 0 24 24" fill="none" strokeWidth="1.5" stroke="currentColor" aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M6.827 6.175A2.31 2.31 0 0 1 5.186 7.23c-.38.054-.757.112-1.134.175C2.999 7.58 2.25 8.507 2.25 9.574V18a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18V9.574c0-1.067-.75-1.994-1.802-2.169a47.865 47.865 0 0 0-1.134-.175 2.31 2.31 0 0 1-1.64-1.055l-.822-1.316a2.192 2.192 0 0 0-1.736-1.039 48.774 48.774 0 0 0-5.232 0 2.192 2.192 0 0 0-1.736 1.039l-.821 1.316Z" />
    <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 12.75a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0ZM18.75 10.5h.008v.008h-.008V10.5Z" />
  </svg>
);

const IconContact = () => (
  <svg width="20px" height="20px" viewBox="0 0 24 24" fill="none" strokeWidth="1.5" stroke="currentColor" aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M21.75 6.75v10.5A2.25 2.25 0 0 1 19.5 19.5h-15a2.25 2.25 0 0 1-2.25-2.25V6.75m19.5 0A2.25 2.25 0 0 0 19.5 4.5h-15a2.25 2.25 0 0 0-2.25 2.25m19.5 0-8.546 5.698a2.25 2.25 0 0 1-2.408 0L2.25 6.75" />
  </svg>
);

const IconPeople = () => (
  <svg width="20px" height="20px" viewBox="0 0 24 24" fill="none" strokeWidth="1.5" stroke="currentColor" aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M15 19.128a9.38 9.38 0 0 0 2.625.372 9.337 9.337 0 0 0 4.121-.952 4.125 4.125 0 0 0-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 0 1 8.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.21a6.375 6.375 0 0 1 11.964-3.07M12 6.375a3.375 3.375 0 1 1-6.75 0 3.375 3.375 0 0 1 6.75 0Zm8.25 2.25a2.625 2.625 0 1 1-5.25 0 2.625 2.625 0 0 1 5.25 0Z" />
  </svg>
);

const IconSubmenuArrow = () => (
  <svg width="14px" height="14px" viewBox="0 0 24 24" fill="none" strokeWidth="2" stroke="currentColor" aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
  </svg>
);

/* Three figures side by side. Drawn here rather than pasted from an icon set:
   every SVG in this file is hand-written so none of them can smuggle in a
   <style> block, which is exactly how the legacy community page ended up
   shrinking every icon on the site. */
const IconCommunity = (props) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" {...props}>
    <circle cx="12" cy="8" r="2.6" strokeLinecap="round" />
    <circle cx="5" cy="10" r="2" strokeLinecap="round" />
    <circle cx="19" cy="10" r="2" strokeLinecap="round" />
    <path strokeLinecap="round" strokeLinejoin="round" d="M7.5 18.5a4.5 4.5 0 0 1 9 0" />
    <path strokeLinecap="round" strokeLinejoin="round" d="M1.8 18a3.4 3.4 0 0 1 3.9-3.3M22.2 18a3.4 3.4 0 0 0-3.9-3.3" />
  </svg>
);

const IconChatrooms = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M21 16a2 2 0 0 1-2 2H8l-5 3V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z" />
  </svg>
);

export function staffChatroomsLink(locale) {
  return {
    page: 'Chatrooms',
    href: customerChatroomUrl(locale),
    label: normalizeUiLocale(locale, 'vi') === 'vi' ? 'Phòng trò chuyện' : 'Chatrooms',
    icon: IconChatrooms,
  };
}

export const DRAWER_LINKS = [
  { page: 'Home', href: '#/Home', label: 'Trang Chủ', icon: IconHome, closeOnly: true },
  { page: 'orgStructure', href: '/structure/', label: 'Cơ Cấu & Tổ Chức', icon: IconOrg, closeOnly: true },
  { page: 'ourWork', href: '#/ourWork', label: 'Công Việc', icon: IconWork, closeOnly: true },
  { page: 'pastProjects', href: '#/pastProjects', label: 'Đề Tài, Dự Án', icon: IconProjects, closeOnly: true },
  { page: 'News', href: '#/News', label: 'Tin Tức & Sự Kiện', icon: IconNews, closeOnly: true },
  { page: 'communityActivities', href: '#/communityActivities', label: 'Hoạt Động Cộng Đồng', icon: IconCommunity, closeOnly: true, drawerOnly: true },
  { page: 'aboutUs', href: '#/aboutUs', label: 'Về Chúng Tôi', icon: IconAbout, closeOnly: true },
  { page: 'Contact', href: MAIN_SITE_PAGE_PATHS.Contact, label: 'Liên Hệ', icon: IconContact },
];

/** Path-based drawer links for the standalone home React app. */
export const STANDALONE_DRAWER_LINKS = [
  { page: 'Home', href: '/', label: 'Trang Chủ', icon: IconHome, closeOnly: true },
  { page: 'orgStructure', href: '/structure/', label: 'Cơ Cấu & Tổ Chức', icon: IconOrg, closeOnly: true },
  { page: 'ourWork', href: '/our-work', label: 'Công Việc', icon: IconWork, closeOnly: true },
  { page: 'pastProjects', href: '/past-projects', label: 'Đề Tài, Dự Án', icon: IconProjects, closeOnly: true },
  { page: 'News', href: newsroomUrl('vi'), label: 'Tin Tức & Sự Kiện', icon: IconNews, closeOnly: true },
  { page: 'communityActivities', href: '/community-activities', label: 'Hoạt Động Cộng Đồng', icon: IconCommunity, closeOnly: true, drawerOnly: true },
  { page: 'aboutUs', href: '/about-us', label: 'Về Chúng Tôi', icon: IconAbout, closeOnly: true },
  { page: 'Contact', href: MAIN_SITE_PAGE_PATHS.Contact, label: 'Liên Hệ', icon: IconContact },
];

export const PEOPLE_SUBMENU = {
  page: 'ourPeople',
  label: 'Nhân Lực',
  icon: IconPeople,
  items: [
    {
      page: 'meetOurExperts',
      href: '/people/experts',
      label: 'Chuyên Gia',
      className: 'moe-subMenu',
      icon: IconSubmenuArrow,
    },
    {
      page: 'coreTeam',
      href: '/people/core-team',
      label: 'Cán Bộ',
      className: 'core-subMenu',
      icon: IconSubmenuArrow,
    },
  ],
};

export {
  IconHome,
  IconOrg,
  IconWork,
  IconProjects,
  IconNews,
  IconAbout,
  IconContact,
  IconPeople,
  IconSubmenuArrow,
};
