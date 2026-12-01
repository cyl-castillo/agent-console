import { Icon } from "./Icon";
import { Modal } from "./Modal";
import { SHORTCUT_GROUPS } from "../lib/shortcuts";

export function ShortcutsModal({ onClose }: { onClose: () => void }) {
  return (
    <Modal onClose={onClose} className="shortcuts-modal" ariaLabel="Keyboard Shortcuts">
      <div className="shortcuts-head">
        <div>
          <div className="shortcuts-title">Keyboard Shortcuts</div>
          <div className="shortcuts-subtitle">
            Outside the terminal: inside it, the keys belong to the shell and the agent.
          </div>
        </div>
        <button className="gs-close" onClick={onClose} title="Close" aria-label="Close">
          <Icon name="x" size={14} />
        </button>
      </div>

      <div className="shortcuts-groups">
        {SHORTCUT_GROUPS.map((group) => (
          <section className="shortcuts-group" key={group.title}>
            <div className="shortcuts-group-title">{group.title}</div>
            {group.rows.map(({ keys, label }) => (
              <div className="shortcuts-row" key={keys}>
                <span className="shortcuts-label">{label}</span>
                <span className="shortcuts-keys">
                  {keys.split("+").map((k, i, all) => (
                    <span key={`${keys}-${k}-${i}`}>
                      <kbd>{k}</kbd>
                      {i < all.length - 1 && <span className="shortcut-plus">+</span>}
                    </span>
                  ))}
                </span>
              </div>
            ))}
          </section>
        ))}
      </div>
    </Modal>
  );
}
