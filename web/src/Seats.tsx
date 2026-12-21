import { MAX_MEMBERS } from "../../shared/protocol.ts";

export interface Seat {
  id: string;
  name: string;
  note?: string;
  away?: boolean;
  speaking?: boolean;
  /** Can use the playback controls. */
  remote?: boolean;
}

interface Props {
  seats: Seat[];
  selected?: string | null;
  onSelect?: (id: string) => void;
  onInvite?: () => void;
}

/** The ten seats of the room. A room never holds more, so an empty seat always means space for one more person. */
export function Seats({ seats, selected, onSelect, onInvite }: Props) {
  return (
    <ul className="seats" aria-label={`${seats.length} of ${MAX_MEMBERS} seats taken`}>
      {Array.from({ length: MAX_MEMBERS }, (_, i) => {
        const seat = seats[i];
        if (!seat) {
          const invite = i === seats.length && onInvite;
          return (
            <li key={`empty-${i}`} className="seat empty">
              {invite ? (
                <button className="chair" onClick={onInvite} aria-label="Invite someone to this seat">
                  <span className="cushion">+</span>
                </button>
              ) : (
                <div className="chair" aria-hidden="true">
                  <span className="cushion" />
                </div>
              )}
              {invite && <span className="who">Invite</span>}
            </li>
          );
        }
        const classes = ["seat", seat.away && "away", seat.speaking && "speaking", selected === seat.id && "selected"].filter(Boolean).join(" ");
        const chair = <span className="cushion">{[...seat.name][0]?.toUpperCase()}</span>;
        return (
          <li key={seat.id} className={classes}>
            {onSelect ? (
              <button className="chair" onClick={() => onSelect(seat.id)} aria-pressed={selected === seat.id} aria-label={`Options for ${seat.name}`}>
                {chair}
              </button>
            ) : (
              <div className="chair">{chair}</div>
            )}
            {seat.remote && <span className="remote" role="img" aria-label="Can control playback" title="Can control playback" />}
            <span className="who">{seat.name}</span>
            {seat.note && <span className="note">{seat.note}</span>}
          </li>
        );
      })}
    </ul>
  );
}
