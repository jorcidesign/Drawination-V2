// src/history/commands/index.ts
import './StrokeCommand';
import './EraseCommand';
import './HideCommand';
import './TransformCommand';
import './LayerCommand';
import './BackgroundColorCommand';
import './DuplicateGroupCommand'; // ← nuevo comando atómico
import './NudgeCommand';
import './ImageCommand';
import './ZOrderCommand';

export { CommandFactory } from './CommandFactory';