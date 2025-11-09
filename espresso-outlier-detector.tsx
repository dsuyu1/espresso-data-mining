import React, { useState } from 'react';
import { Upload, AlertCircle, CheckCircle, TrendingUp, Activity } from 'lucide-react';

const EspressoOutlierDetector = () => {
  const [files, setFiles] = useState([]);
  const [analysis, setAnalysis] = useState(null);
  const [loading, setLoading] = useState(false);

  const parseEspressoLog = (text) => {
    const lines = text.trim().split('\n');
    const data = {};
    
    lines.forEach(line => {
      const match = line.match(/^(\w+)\s+(.+)$/);
      if (match) {
        const [, key, values] = match;
        if (values.startsWith('{')) {
          const nums = values.slice(1, -1).split(/\s+/).map(Number);
          data[key] = nums;
        } else {
          data[key] = parseFloat(values);
        }
      }
    });
    
    return data;
  };

  const extractFeatures = (data) => {
    const pressure = data.espresso_pressure || [];
    const flow = data.espresso_flow || [];
    const temp_basket = data.espresso_temperature_basket || [];
    const temp_mix = data.espresso_temperature_mix || [];
    const resistance = data.espresso_resistance || [];
    const elapsed = data.espresso_elapsed || [];
    
    // Statistical features
    const mean = arr => arr.reduce((a, b) => a + b, 0) / arr.length;
    const std = arr => {
      const m = mean(arr);
      return Math.sqrt(arr.reduce((sq, n) => sq + (n - m) ** 2, 0) / arr.length);
    };
    
    // Find extraction phase (when pressure > 5 bar)
    const extractionStart = pressure.findIndex(p => p > 5);
    const extractionPhase = pressure.slice(extractionStart);
    const flowExtraction = flow.slice(extractionStart);
    const resistanceExtraction = resistance.slice(extractionStart);
    
    return {
      // Pressure features
      pressureMean: mean(extractionPhase),
      pressureStd: std(extractionPhase),
      pressureMax: Math.max(...pressure),
      pressurePeakTime: elapsed[pressure.indexOf(Math.max(...pressure))],
      
      // Flow features
      flowMean: mean(flowExtraction),
      flowStd: std(flowExtraction),
      flowInitial: mean(flow.slice(0, 20)),
      flowFinal: mean(flow.slice(-20)),
      
      // Resistance features
      resistanceMean: mean(resistanceExtraction),
      resistanceStd: std(resistanceExtraction),
      resistanceMax: Math.max(...resistance),
      
      // Temperature features
      tempBasketMean: mean(temp_basket.slice(extractionStart)),
      tempMixMean: mean(temp_mix.slice(extractionStart)),
      tempStability: std(temp_basket.slice(extractionStart)),
      
      // Time features
      extractionTime: elapsed[elapsed.length - 1],
      timeToFullPressure: elapsed[pressure.findIndex(p => p > 7)],
      
      // Rate of change
      pressureRamp: pressure.slice(20, 60).reduce((acc, p, i, arr) => 
        i > 0 ? acc + (p - arr[i-1]) : acc, 0) / 40,
      
      // Flow/Pressure ratio
      flowPressureRatio: mean(flowExtraction) / mean(extractionPhase)
    };
  };

  const normalizeFeatures = (featuresArray) => {
    const keys = Object.keys(featuresArray[0]);
    const normalized = featuresArray.map(() => ({}));
    
    keys.forEach(key => {
      const values = featuresArray.map(f => f[key]);
      const mean = values.reduce((a, b) => a + b, 0) / values.length;
      const std = Math.sqrt(values.reduce((sq, n) => sq + (n - mean) ** 2, 0) / values.length);
      
      featuresArray.forEach((f, i) => {
        normalized[i][key] = std === 0 ? 0 : (f[key] - mean) / std;
      });
    });
    
    return normalized;
  };

  const euclideanDistance = (a, b) => {
    return Math.sqrt(Object.keys(a).reduce((sum, key) => 
      sum + Math.pow(a[key] - b[key], 2), 0));
  };

  const isolationForestScore = (features, allFeatures) => {
    // Simplified isolation score based on average distance to all other points
    const distances = allFeatures.map(other => euclideanDistance(features, other));
    return distances.reduce((a, b) => a + b, 0) / distances.length;
  };

  const localOutlierFactor = (features, allFeatures, k = 5) => {
    // Calculate k-nearest neighbors distances
    const distances = allFeatures.map((other, idx) => ({
      dist: euclideanDistance(features, other),
      idx
    })).sort((a, b) => a.dist - b.dist);
    
    const knn = distances.slice(1, k + 1); // Exclude self
    const avgDist = knn.reduce((sum, d) => sum + d.dist, 0) / k;
    
    return avgDist;
  };

  const analyzeFiles = async () => {
    if (files.length !== 13) {
      alert('Please upload exactly 13 espresso log files');
      return;
    }
    
    setLoading(true);
    
    try {
      // Parse all files
      const parsedData = files.map(file => ({
        name: file.name,
        data: parseEspressoLog(file.content)
      }));
      
      // Extract features
      const features = parsedData.map(f => extractFeatures(f.data));
      
      // Normalize features
      const normalizedFeatures = normalizeFeatures(features);
      
      // Calculate anomaly scores
      const scores = normalizedFeatures.map((feat, idx) => ({
        index: idx,
        name: parsedData[idx].name,
        isolationScore: isolationForestScore(feat, normalizedFeatures),
        lofScore: localOutlierFactor(feat, normalizedFeatures)
      }));
      
      // Calculate composite score
      scores.forEach(s => {
        s.compositeScore = (s.isolationScore + s.lofScore) / 2;
      });
      
      // Sort by composite score (higher = more anomalous)
      scores.sort((a, b) => b.compositeScore - a.compositeScore);
      
      // Identify outlier
      const outlier = scores[0];
      const outlierFeatures = features[outlier.index];
      const avgFeatures = {};
      
      // Calculate average features for comparison
      Object.keys(features[0]).forEach(key => {
        const values = features.filter((_, i) => i !== outlier.index).map(f => f[key]);
        avgFeatures[key] = values.reduce((a, b) => a + b, 0) / values.length;
      });
      
      // Identify key differences
      const differences = Object.keys(outlierFeatures).map(key => ({
        feature: key,
        outlierValue: outlierFeatures[key],
        avgValue: avgFeatures[key],
        percentDiff: Math.abs((outlierFeatures[key] - avgFeatures[key]) / avgFeatures[key] * 100)
      })).sort((a, b) => b.percentDiff - a.percentDiff);
      
      setAnalysis({
        scores,
        outlier,
        topDifferences: differences.slice(0, 8),
        parsedData
      });
      
    } catch (error) {
      console.error('Analysis error:', error);
      alert('Error analyzing files: ' + error.message);
    }
    
    setLoading(false);
  };

  const handleFileUpload = async (event) => {
    const uploadedFiles = Array.from(event.target.files);
    
    const filePromises = uploadedFiles.map(file => {
      return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = (e) => {
          resolve({
            name: file.name,
            content: e.target.result
          });
        };
        reader.readAsText(file);
      });
    });
    
    const loadedFiles = await Promise.all(filePromises);
    setFiles(loadedFiles);
    setAnalysis(null);
  };

  const formatFeatureName = (name) => {
    return name.replace(/([A-Z])/g, ' $1')
      .replace(/^./, str => str.toUpperCase())
      .trim();
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-amber-50 to-orange-100 p-8">
      <div className="max-w-6xl mx-auto">
        <div className="bg-white rounded-2xl shadow-2xl p-8">
          <div className="flex items-center gap-3 mb-6">
            <Activity className="w-10 h-10 text-amber-600" />
            <h1 className="text-3xl font-bold text-gray-800">
              Espresso Outlier Detection System
            </h1>
          </div>
          
          <p className="text-gray-600 mb-8">
            Upload 13 espresso brewing logs to identify the shot made with old coffee beans
          </p>
          
          {/* Upload Section */}
          <div className="mb-8">
            <label className="flex flex-col items-center justify-center w-full h-40 border-2 border-dashed border-amber-300 rounded-lg cursor-pointer bg-amber-50 hover:bg-amber-100 transition-colors">
              <div className="flex flex-col items-center justify-center pt-5 pb-6">
                <Upload className="w-12 h-12 text-amber-500 mb-3" />
                <p className="mb-2 text-sm text-gray-700">
                  <span className="font-semibold">Click to upload</span> or drag and drop
                </p>
                <p className="text-xs text-gray-500">13 espresso log files required</p>
              </div>
              <input
                type="file"
                className="hidden"
                multiple
                accept=".txt,.log"
                onChange={handleFileUpload}
              />
            </label>
            
            {files.length > 0 && (
              <div className="mt-4 p-4 bg-green-50 rounded-lg">
                <p className="text-sm text-green-800 font-medium">
                  ✓ {files.length} files uploaded
                </p>
              </div>
            )}
          </div>
          
          {/* Analyze Button */}
          {files.length === 13 && !analysis && (
            <button
              onClick={analyzeFiles}
              disabled={loading}
              className="w-full bg-amber-600 hover:bg-amber-700 text-white font-bold py-3 px-6 rounded-lg transition-colors disabled:bg-gray-400 disabled:cursor-not-allowed flex items-center justify-center gap-2"
            >
              {loading ? (
                <>
                  <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  Analyzing...
                </>
              ) : (
                <>
                  <TrendingUp className="w-5 h-5" />
                  Analyze Espresso Logs
                </>
              )}
            </button>
          )}
          
          {/* Results Section */}
          {analysis && (
            <div className="mt-8 space-y-6">
              {/* Outlier Identification */}
              <div className="bg-red-50 border-2 border-red-300 rounded-lg p-6">
                <div className="flex items-start gap-3">
                  <AlertCircle className="w-8 h-8 text-red-600 flex-shrink-0 mt-1" />
                  <div className="flex-1">
                    <h2 className="text-2xl font-bold text-red-800 mb-2">
                      Outlier Detected!
                    </h2>
                    <p className="text-lg text-red-700 mb-4">
                      <span className="font-bold">{analysis.outlier.name}</span> is likely the shot made with old coffee beans
                    </p>
                    <div className="grid grid-cols-2 gap-4 text-sm">
                      <div className="bg-white p-3 rounded">
                        <p className="text-gray-600">Isolation Score</p>
                        <p className="text-xl font-bold text-red-600">
                          {analysis.outlier.isolationScore.toFixed(4)}
                        </p>
                      </div>
                      <div className="bg-white p-3 rounded">
                        <p className="text-gray-600">LOF Score</p>
                        <p className="text-xl font-bold text-red-600">
                          {analysis.outlier.lofScore.toFixed(4)}
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
              
              {/* Key Differences */}
              <div className="bg-blue-50 border border-blue-200 rounded-lg p-6">
                <h3 className="text-xl font-bold text-blue-900 mb-4 flex items-center gap-2">
                  <CheckCircle className="w-6 h-6" />
                  Key Differences from Fresh Coffee
                </h3>
                <div className="space-y-3">
                  {analysis.topDifferences.slice(0, 6).map((diff, idx) => (
                    <div key={idx} className="bg-white p-4 rounded-lg">
                      <div className="flex justify-between items-start mb-2">
                        <p className="font-medium text-gray-800">
                          {formatFeatureName(diff.feature)}
                        </p>
                        <span className="text-sm font-bold text-blue-600">
                          {diff.percentDiff.toFixed(1)}% diff
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-4 text-sm">
                        <div>
                          <p className="text-gray-500">Outlier</p>
                          <p className="font-medium">{diff.outlierValue.toFixed(3)}</p>
                        </div>
                        <div>
                          <p className="text-gray-500">Avg Fresh</p>
                          <p className="font-medium">{diff.avgValue.toFixed(3)}</p>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
              
              {/* All Scores Ranking */}
              <div className="bg-gray-50 border border-gray-200 rounded-lg p-6">
                <h3 className="text-xl font-bold text-gray-900 mb-4">
                  Anomaly Score Rankings (All Shots)
                </h3>
                <div className="space-y-2">
                  {analysis.scores.map((score, idx) => (
                    <div
                      key={idx}
                      className={`p-3 rounded-lg flex justify-between items-center ${
                        idx === 0
                          ? 'bg-red-100 border-2 border-red-400'
                          : 'bg-white border border-gray-200'
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        <span className="font-bold text-lg text-gray-700 w-8">
                          #{idx + 1}
                        </span>
                        <span className={idx === 0 ? 'font-bold text-red-800' : 'text-gray-700'}>
                          {score.name}
                        </span>
                      </div>
                      <div className="text-right">
                        <p className="text-sm text-gray-500">Composite Score</p>
                        <p className={`font-bold ${idx === 0 ? 'text-red-600' : 'text-gray-700'}`}>
                          {score.compositeScore.toFixed(4)}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
        
        {/* Info Footer */}
        <div className="mt-6 text-center text-sm text-gray-600">
          <p>Using Isolation Forest + Local Outlier Factor algorithms</p>
          <p className="mt-1">Old coffee typically shows faster flow, lower resistance, and different extraction patterns</p>
        </div>
      </div>
    </div>
  );
};

export default EspressoOutlierDetector;
