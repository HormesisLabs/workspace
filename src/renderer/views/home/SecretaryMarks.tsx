import { HomeIcon } from '../../components/icons/HomeIcon'
import { SECRETARY_LABEL } from './secretary'
import './secretary.css'

/** 667b: the Secretary's mark on its card, before its name: a desk bell on a tile in the role colour. */
export const SecretaryMark = () => <span className="home-secretary-mark" role="img" aria-label={SECRETARY_LABEL} title={`${SECRETARY_LABEL} · answers your questions about this project`}><HomeIcon id="secretary" size={12} /></span>

/** The card's tag, drawn only for a Secretary whose name does not say it (`secretaryTag`). */
export const SecretaryTag = ({ label }: { label: string }) => <span className="home-map-label home-secretary-tag">{label}</span>
