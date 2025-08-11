import mongoose from 'mongoose';

const facultySchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
  collegeId: { type: String, required: true },
  name: { type: String, required: true },
  subjects: [{ type: String, required: true }], // List of subjects taught
  classes: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Class' }], // Classes where faculty is class teacher or subject teacher
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // Admin who created
  createdAt: { type: Date, default: Date.now }
});

// Index for efficient querying
facultySchema.index({ user: 1 });
facultySchema.index({ classes: 1 });

export default mongoose.model('Faculty', facultySchema);