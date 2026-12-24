import Chat from '@/components/Chat';
import Map from '@/components/Map';
import classes from '@/styles/page.module.css';

export default function HomePage() {
  return (
    <div className={classes.page}>
      <Chat />
      <Map />
    </div>
  );
}
