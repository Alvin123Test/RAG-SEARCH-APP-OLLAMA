import './global.css';

export const metadata = {
  title: 'RAG Search',
  description: 'Search your uploaded documents',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>{children}</body>
    </html>
  );
}