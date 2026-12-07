type SettingsPageHeaderProps = {
  subtitle: string;
  title: string;
};

export function SettingsPageHeader({ subtitle, title }: SettingsPageHeaderProps) {
  return (
    <header className="sr-only">
      <h1>{title}</h1>
      <p>{subtitle}</p>
    </header>
  );
}
